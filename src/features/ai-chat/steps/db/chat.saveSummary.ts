import { requireSignedIn } from "../../../../lib/authz.ts";
import { ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import { SummarizedSchema } from "../../domain.ts";
import { dayKeyOf, summarySlotOf } from "../../pure.ts";

/**
 * Stores a new summary as a row. Rows are never replaced: each summary is a new row at a place named by the last message
 * it covers, and the latest one wins. A summary that cannot be stored (two sends made one at the same time, so the place
 * is taken, or the write failed) is not an error: the strip goes on with the window input, as if the summary had failed.
 */
export const saveSummary = defineStep({
  name: "db.chat.saveSummary",
  class: "db",
  input: SummarizedSchema,
  output: SummarizedSchema,
  permissions: { reads: [], writes: ["chat_messages"], storage: [] },
  errors: ["unauthorized"],
  uses: ["database", "ids", "clock"],
  sensitive: true,
  run: async (input, ctx) => {
    const who = requireSignedIn(input.principal, { step: "db.chat.saveSummary", stripId: ctx.stripId });
    if (!who.ok) return who;
    if (input.summary === null) return ok(input);

    const created = await ctx.database.write("chat_messages").create({
      id: ctx.ids.next(),
      conversationId: input.conversationId,
      accountId: who.value.accountId,
      seq: 0,
      slot: summarySlotOf(input.conversationId, input.summary.upToSeq),
      kind: "summary",
      role: "summary",
      content: JSON.stringify({ text: input.summary.text, coversSeq: input.summary.upToSeq }),
      dayKey: dayKeyOf(who.value.accountId, ctx.clock.now()),
    });
    if (created.ok) return ok(input);
    ctx.log.debug(`summary not stored: ${created.error.kind}`);
    return ok({ ...input, summary: null, failedKind: created.error.kind });
  },
});
