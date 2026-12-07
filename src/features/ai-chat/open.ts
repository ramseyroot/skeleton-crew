// The part that `db.chat.openSend` and `db.chat.openSubmit` share: the owner check, the caps, and storing the new row.
// It is a plain function, not a step: each of those steps declares its own manifest and calls it.

import { err, makeError, ok } from "../../lib/result.ts";
import type { Result } from "../../lib/result.ts";
import type { DbReader, DbWriter } from "../../ports/database.ts";
import { loadOwned, loadRows } from "./domain.ts";
import type { ChatMessage, ChatSettings, StoredRow } from "./domain.ts";
import { dayKeyOf, nextSeq, readRows, slotOf } from "./pure.ts";
import type { Entry } from "./pure.ts";

type Db = { read(collection: string): DbReader; write(collection: string): DbWriter };

export type OpenArgs = {
  where: { step: string; stripId: string };
  accountId: string;
  conversationId: string;
  settings: ChatSettings;
  /** The row to store: a user message or a tool message. */
  role: "user" | "tool";
  message: ChatMessage;
  /** Checks the stored messages before anything is written. */
  precheck: (entries: readonly Entry[]) => Result<void>;
  database: Db;
  newId: () => string;
  nowIso: string;
};

/** Checks the owner, the row cap, the stored messages (`precheck`) and the daily cap, then stores the new row. Returns every stored row and today's count. */
export async function openTurn(args: OpenArgs): Promise<Result<{ rows: StoredRow[]; usedToday: number }>> {
  const { where, accountId, conversationId, settings } = args;
  const owned = await loadOwned(args.database.read("conversations"), accountId, conversationId, where);
  if (!owned.ok) return owned;
  const loaded = await loadRows(args.database.read("chat_messages"), conversationId);
  if (!loaded.ok) return err(loaded.error);
  const rows = loaded.value;

  if (rows.length >= settings.maxRows) {
    return err(
      makeError("validation", where.step, where.stripId, "the conversation is full", {
        audience: "user",
        userMessage: "This conversation is full. Start a new one.",
      }),
    );
  }

  const checked = args.precheck(readRows(rows).entries);
  if (!checked.ok) return checked;

  const dayKey = dayKeyOf(accountId, args.nowIso);
  const today = await args.database.read("chat_messages").findBy("dayKey", dayKey);
  if (!today.ok) return err(today.error);
  const usedBefore = today.value.filter((r) => r.kind === "summary" || r.role === "user" || r.role === "tool").length;
  if (usedBefore >= settings.dailyCap) {
    return err(
      makeError("rate_limited", where.step, where.stripId, "the daily cap is reached", {
        audience: "user",
        userMessage: "You have reached the limit of messages for today. Try again tomorrow.",
        retryable: true,
      }),
    );
  }

  const seq = nextSeq(rows);
  const created = await args.database.write("chat_messages").create({
    id: args.newId(),
    conversationId,
    accountId,
    seq,
    slot: slotOf(conversationId, seq),
    kind: "message",
    role: args.role,
    content: JSON.stringify(args.message),
    dayKey,
  });
  if (!created.ok) {
    if (created.error.kind !== "conflict") return err(created.error);
    return err(
      makeError("conflict", where.step, where.stripId, "the order number was taken", {
        audience: "user",
        userMessage: "Another message was sent at the same time. Try again.",
        retryable: true,
      }),
    );
  }
  const stored: StoredRow = {
    id: created.value.id,
    seq,
    kind: "message",
    role: args.role,
    content: JSON.stringify(args.message),
    createdAt: created.value.createdAt,
  };
  return ok({ rows: [...rows, stored], usedToday: usedBefore + 1 });
}
