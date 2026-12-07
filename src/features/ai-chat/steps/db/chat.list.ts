import { requireSignedIn } from "../../../../lib/authz.ts";
import { err, makeError, ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import { CheckedPageSchema, ConversationPageSchema } from "../../domain.ts";
import type { ConversationView } from "../../domain.ts";

/** True when `a` comes before `b` in the listing: newer first, and for the same time the larger id first. */
const before = (a: { updatedAt: string; id: string }, b: { updatedAt: string; id: string }): boolean =>
  a.updatedAt === b.updatedAt ? a.id > b.id : a.updatedAt > b.updatedAt;

/**
 * Lists the signed-in account's conversations, newest first. The cursor names the last conversation returned (its update
 * time and id), so a conversation that changes between two pages never repeats or skips another one.
 */
export const listChats = defineStep({
  name: "db.chat.list",
  class: "db",
  input: CheckedPageSchema,
  output: ConversationPageSchema,
  permissions: { reads: ["conversations"], writes: [], storage: [] },
  errors: ["unauthorized", "network"],
  uses: ["database"],
  sensitive: true,
  run: async (input, ctx) => {
    const who = requireSignedIn(input.principal, { step: "db.chat.list", stripId: ctx.stripId });
    if (!who.ok) return who;

    let after: { updatedAt: string; id: string } | null = null;
    if (input.cursor !== null) {
      const cut = input.cursor.lastIndexOf("|");
      if (cut <= 0 || cut === input.cursor.length - 1) {
        return err(
          makeError("validation", "db.chat.list", ctx.stripId, "bad cursor", { audience: "user", userMessage: "That page cursor is not valid." }),
        );
      }
      after = { updatedAt: input.cursor.slice(0, cut), id: input.cursor.slice(cut + 1) };
    }

    const found = await ctx.database.read("conversations").findBy("accountId", who.value.accountId);
    if (!found.ok) return err(found.error);
    const all: ConversationView[] = found.value
      .map((r) => ({ id: r.id, title: r.title === null ? null : String(r.title), createdAt: r.createdAt, updatedAt: r.updatedAt }))
      .sort((a, b) => (before(a, b) ? -1 : 1));
    const from = after;
    const remaining = from === null ? all : all.filter((c) => before(from, c));
    const items = remaining.slice(0, input.limit);
    const last = items[items.length - 1];
    return ok({ items, nextCursor: remaining.length > items.length && last !== undefined ? `${last.updatedAt}|${last.id}` : null });
  },
});
