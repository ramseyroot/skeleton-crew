import { err, makeError, ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import type { Message } from "../../../../ports/llm.ts";
import { FinalInputSchema, RepliedSchema } from "../../domain.ts";
import { REPLY_MAX_OUTPUT_TOKENS } from "../../settings.ts";
import { chatTools } from "../../tools.ts";

/**
 * Makes the one model call of a send: the system text, the messages, the app's tools (none by default) and a fixed
 * output size. An error of the port passes through with its kind and its retry flag. A reply with no text and no tool
 * call is an `upstream` error: it could not be stored as a message the port would accept again.
 */
export const replyChat = defineStep({
  name: "api.chat.reply",
  class: "api",
  input: FinalInputSchema,
  output: RepliedSchema,
  permissions: { reads: [], writes: [], storage: [] },
  errors: ["forbidden", "rate_limited", "network", "upstream"],
  uses: ["llm"],
  sensitive: true,
  run: async (input, ctx) => {
    const reply = await ctx.llm.complete({
      system: input.system,
      messages: input.messages as Message[],
      ...(chatTools.length > 0 ? { tools: chatTools } : {}),
      maxOutputTokens: REPLY_MAX_OUTPUT_TOKENS,
    });
    if (!reply.ok) return err(reply.error);
    if (reply.value.text === "" && reply.value.toolCalls.length === 0) {
      return err(makeError("upstream", "api.chat.reply", ctx.stripId, "the model gave an empty reply", { retryable: true }));
    }
    return ok({
      principal: input.principal,
      conversationId: input.conversationId,
      text: reply.value.text,
      toolCalls: reply.value.toolCalls,
      model: reply.value.model,
      usage: { inputTokens: reply.value.usage.inputTokens, outputTokens: reply.value.usage.outputTokens },
    });
  },
});
