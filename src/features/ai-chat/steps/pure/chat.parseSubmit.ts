import { requireSignedIn } from "../../../../lib/authz.ts";
import { err, makeError, ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import { MAX_TOOL_RESULT_BYTES } from "../../../../ports/llm.ts";
import { CheckedSubmitSchema, SubmitRequestSchema } from "../../domain.ts";
import { resolveLimit, resolveSettings } from "../../pure.ts";

/** The size of a result as JSON text, or `null` when it is not JSON data. */
function sizeOf(value: unknown): number | null {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? null : text.length;
  } catch {
    return null;
  }
}

/**
 * Checks who is asking, the results and the optional `inputLimit`. There must be at least one result. Each call id appears
 * once, and each result is JSON data of at most 50 KB. The limit follows the same rule as in a send. Whether the results
 * match the waiting calls is checked in the next step, which reads the stored messages.
 */
export const parseSubmit = defineStep({
  name: "pure.chat.parseSubmit",
  class: "pure",
  input: SubmitRequestSchema,
  output: CheckedSubmitSchema,
  permissions: { reads: [], writes: [], storage: [] },
  errors: ["validation", "unauthorized"],
  sensitive: true,
  run: (input, ctx) => {
    const where = "pure.chat.parseSubmit";
    const who = requireSignedIn(input.principal, { step: where, stripId: ctx.stripId });
    if (!who.ok) return who;
    const refuse = (internal: string, userMessage: string) =>
      err(makeError("validation", where, ctx.stripId, internal, { audience: "user", userMessage }));

    if (input.results.length === 0) return refuse("no results", "Send one result for each waiting action.");
    const ids = input.results.map((r) => r.callId);
    if (new Set(ids).size !== ids.length) return refuse("a call id appears twice", "Send one result for each waiting action.");
    for (const r of input.results) {
      const size = sizeOf(r.result);
      if (size === null) return refuse("a result is not JSON data", "A result must be JSON data.");
      if (size > MAX_TOOL_RESULT_BYTES) return refuse("a result is too large", "A result is too large.");
    }

    const settings = resolveSettings(input.settings);
    const limit = resolveLimit(input.inputLimit, settings);
    if (limit === null) return refuse("input limit is not a positive whole number", "The input limit must be a positive whole number.");
    return ok({ principal: input.principal, conversationId: input.conversationId, results: input.results, limit, settings });
  },
});
