import { MAX_MESSAGES } from "../../../../ports/llm.ts";
import { err, makeError, ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import { FinalInputSchema, SummarizedSchema } from "../../domain.ts";
import { buildSystem, estimateInput, startAtUser } from "../../pure.ts";

/**
 * Makes the final input and applies the input limit.
 * A new summary replaces the older messages: its text goes in the system text, and the kept messages follow. When a summary
 * was due and failed, the call uses the window cut instead. Then, while the estimate is over the limit, the oldest message
 * is dropped and the cut steps forward to a user message, down to the last user turn. When that turn alone is over the
 * limit, the call is refused before any model call.
 */
export const finalInput = defineStep({
  name: "pure.chat.finalInput",
  class: "pure",
  input: SummarizedSchema,
  output: FinalInputSchema,
  permissions: { reads: [], writes: [], storage: [] },
  errors: ["validation"],
  sensitive: true,
  run: (input, ctx) => {
    let system = input.system;
    let messages = input.messages;
    if (input.summary !== null && input.due !== null) {
      system = buildSystem(input.summary.text);
      messages = input.due.keep;
    } else if (input.due !== null) {
      messages = input.windowMessages;
    }

    const lastUser = (): number => messages.map((m) => m.role).lastIndexOf("user");
    while ((estimateInput(system, messages) > input.limit || messages.length > MAX_MESSAGES) && lastUser() > 0) {
      messages = startAtUser(messages.slice(1));
    }

    if (messages.length === 0 || messages.length > MAX_MESSAGES || estimateInput(system, messages) > input.limit) {
      return err(
        makeError("validation", "pure.chat.finalInput", ctx.stripId, "the last turn is over the input limit", {
          audience: "user",
          userMessage: "That message is too long for the input limit.",
        }),
      );
    }
    return ok({ principal: input.principal, conversationId: input.conversationId, system, messages });
  },
});
