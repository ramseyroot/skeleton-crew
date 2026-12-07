import { requireSignedIn } from "../../../../lib/authz.ts";
import { err, makeError, ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import { assistantMessage } from "../../../../ports/llm.ts";
import { RepliedSchema, TurnViewSchema, loadRows } from "../../domain.ts";
import { dayKeyOf, nextSeq, slotOf } from "../../pure.ts";

const ATTEMPTS = 3;

/**
 * Stores the assistant message exactly as the port returned it, touches the conversation, and returns the reply and the
 * calls the app must run. The model call took time, so another message may have taken the next order number: the step reads
 * the rows again and tries the next number, up to 3 times. A failed touch of the conversation does not lose the reply.
 */
export const saveReply = defineStep({
  name: "db.chat.saveReply",
  class: "db",
  input: RepliedSchema,
  output: TurnViewSchema,
  permissions: { reads: ["chat_messages"], writes: ["chat_messages", "conversations"], storage: [] },
  errors: ["unauthorized", "conflict", "network"],
  uses: ["database", "ids", "clock"],
  sensitive: true,
  run: async (input, ctx) => {
    const who = requireSignedIn(input.principal, { step: "db.chat.saveReply", stripId: ctx.stripId });
    if (!who.ok) return who;
    const content = JSON.stringify(assistantMessage({ text: input.text, toolCalls: input.toolCalls }));

    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      const rows = await loadRows(ctx.database.read("chat_messages"), input.conversationId);
      if (!rows.ok) return err(rows.error);
      const seq = nextSeq(rows.value);
      const created = await ctx.database.write("chat_messages").create({
        id: ctx.ids.next(),
        conversationId: input.conversationId,
        accountId: who.value.accountId,
        seq,
        slot: slotOf(input.conversationId, seq),
        kind: "message",
        role: "assistant",
        content,
        dayKey: dayKeyOf(who.value.accountId, ctx.clock.now()),
      });
      if (created.ok) {
        const touched = await ctx.database.write("conversations").update(input.conversationId, { accountId: who.value.accountId });
        if (!touched.ok) ctx.log.debug(`conversation not touched: ${touched.error.kind}`);
        return ok({ text: input.text, pending: input.toolCalls, model: input.model, usage: input.usage });
      }
      if (created.error.kind !== "conflict") return err(created.error);
    }
    return err(
      makeError("conflict", "db.chat.saveReply", ctx.stripId, "the order number was taken three times", {
        audience: "user",
        userMessage: "Another message was sent at the same time. Try again.",
        retryable: true,
      }),
    );
  },
});
