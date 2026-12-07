import { requireSignedIn } from "../../../../lib/authz.ts";
import { err, makeError, ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import { CheckedSendSchema, SendRequestSchema } from "../../domain.ts";
import { resolveLimit, resolveSettings } from "../../pure.ts";
import { MAX_TEXT_CHARS } from "../../settings.ts";

/**
 * Checks who is asking, the text (1 to 4000 characters after trimming) and the optional `inputLimit`. A limit above the
 * default is ignored and the default is used. A limit that is not a positive whole number is a `validation` error. Nothing
 * is read or written before this passes, so a bad message never reaches the model.
 */
export const parseSend = defineStep({
  name: "pure.chat.parseSend",
  class: "pure",
  input: SendRequestSchema,
  output: CheckedSendSchema,
  permissions: { reads: [], writes: [], storage: [] },
  errors: ["validation", "unauthorized"],
  sensitive: true,
  run: (input, ctx) => {
    const where = "pure.chat.parseSend";
    const who = requireSignedIn(input.principal, { step: where, stripId: ctx.stripId });
    if (!who.ok) return who;
    const text = input.text.trim();
    if (text.length < 1 || text.length > MAX_TEXT_CHARS) {
      return err(
        makeError("validation", where, ctx.stripId, `message has ${text.length} characters`, {
          audience: "user",
          userMessage: `Write a message of 1 to ${MAX_TEXT_CHARS} characters.`,
        }),
      );
    }
    const settings = resolveSettings(input.settings);
    const limit = resolveLimit(input.inputLimit, settings);
    if (limit === null) {
      return err(
        makeError("validation", where, ctx.stripId, "input limit is not a positive whole number", {
          audience: "user",
          userMessage: "The input limit must be a positive whole number.",
        }),
      );
    }
    return ok({ principal: input.principal, conversationId: input.conversationId, text, limit, settings });
  },
});
