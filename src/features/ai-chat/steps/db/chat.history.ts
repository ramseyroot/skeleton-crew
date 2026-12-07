import { requireSignedIn } from "../../../../lib/authz.ts";
import { err, makeError, ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import { CheckedPageSchema, MessagePageSchema, loadOwned, loadRows, parseMessage, parseSummary } from "../../domain.ts";
import type { MessageView } from "../../domain.ts";

/**
 * Returns the messages of one conversation in order, to its owner only. A missing conversation and another account's
 * conversation both answer `not_found`. Summary rows are left out unless the call asks for them: a summary is placed
 * just after the last message it covers. The cursor is the position of the last item returned.
 */
export const historyChat = defineStep({
  name: "db.chat.history",
  class: "db",
  input: CheckedPageSchema,
  output: MessagePageSchema,
  permissions: { reads: ["conversations", "chat_messages"], writes: [], storage: [] },
  errors: ["unauthorized", "not_found", "network"],
  uses: ["database"],
  sensitive: true,
  run: async (input, ctx) => {
    const where = { step: "db.chat.history", stripId: ctx.stripId };
    const who = requireSignedIn(input.principal, where);
    if (!who.ok) return who;
    if (input.conversationId === null) {
      return err(makeError("validation", where.step, where.stripId, "no conversation id", { audience: "user", userMessage: "Choose a conversation." }));
    }
    let after = -1;
    if (input.cursor !== null) {
      after = Number(input.cursor);
      if (!Number.isFinite(after)) {
        return err(makeError("validation", where.step, where.stripId, "bad cursor", { audience: "user", userMessage: "That page cursor is not valid." }));
      }
    }

    const owned = await loadOwned(ctx.database.read("conversations"), who.value.accountId, input.conversationId, where);
    if (!owned.ok) return owned;
    const rows = await loadRows(ctx.database.read("chat_messages"), input.conversationId);
    if (!rows.ok) return err(rows.error);

    const placed: { position: number; view: MessageView }[] = [];
    for (const row of rows.value) {
      if (row.kind === "message") {
        const message = parseMessage(row.content);
        if (message !== null) placed.push({ position: row.seq, view: { kind: "message", id: row.id, seq: row.seq, createdAt: row.createdAt, message } });
      } else if (row.kind === "summary" && input.summaries) {
        const summary = parseSummary(row.content);
        if (summary !== null) {
          placed.push({ position: summary.coversSeq + 0.5, view: { kind: "summary", id: row.id, coversSeq: summary.coversSeq, createdAt: row.createdAt, text: summary.text } });
        }
      }
    }
    placed.sort((a, b) => a.position - b.position);
    const remaining = placed.filter((p) => p.position > after);
    const items = remaining.slice(0, input.limit);
    const last = items[items.length - 1];
    return ok({ items: items.map((p) => p.view), nextCursor: remaining.length > items.length && last !== undefined ? String(last.position) : null });
  },
});
