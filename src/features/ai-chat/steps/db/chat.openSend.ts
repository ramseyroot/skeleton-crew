import { requireSignedIn } from "../../../../lib/authz.ts";
import { err, makeError, ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import { CheckedSendSchema, OpenedSchema } from "../../domain.ts";
import { openTurn } from "../../open.ts";
import { pendingCalls } from "../../pure.ts";

/**
 * Opens a send. In order: the owner check (`not_found` for a missing and a foreign conversation), the row cap, a check that
 * no tool call waits for its results, the daily cap, and then it stores the user message. It returns every stored row. A
 * second send at the same time hits the unique place of the order number and gets a retryable `conflict`.
 */
export const openSend = defineStep({
  name: "db.chat.openSend",
  class: "db",
  input: CheckedSendSchema,
  output: OpenedSchema,
  permissions: { reads: ["conversations", "chat_messages"], writes: ["chat_messages"], storage: [] },
  errors: ["unauthorized", "not_found", "validation", "rate_limited", "conflict", "network"],
  uses: ["database", "ids", "clock"],
  sensitive: true,
  run: async (input, ctx) => {
    const where = { step: "db.chat.openSend", stripId: ctx.stripId };
    const who = requireSignedIn(input.principal, where);
    if (!who.ok) return who;
    const opened = await openTurn({
      where,
      accountId: who.value.accountId,
      conversationId: input.conversationId,
      settings: input.settings,
      role: "user",
      message: { role: "user", parts: [{ kind: "text", text: input.text }] },
      precheck: (entries) =>
        pendingCalls(entries).length > 0
          ? err(
              makeError("validation", where.step, where.stripId, "tool calls wait for results", {
                audience: "user",
                userMessage: "Send the results of the waiting actions before a new message.",
              }),
            )
          : ok(undefined),
      database: ctx.database,
      newId: () => ctx.ids.next(),
      nowIso: ctx.clock.now(),
    });
    if (!opened.ok) return opened;
    return ok({
      principal: input.principal,
      conversationId: input.conversationId,
      limit: input.limit,
      settings: input.settings,
      rows: opened.value.rows,
      usedToday: opened.value.usedToday,
    });
  },
});
