import { ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import type { ChatMessage as Message } from "../../domain.ts";
import { PlannedSchema, SummarizedSchema } from "../../domain.ts";
import { messageText } from "../../pure.ts";
import { SUMMARY_INSTRUCTION, SUMMARY_MAX_OUTPUT_TOKENS } from "../../settings.ts";

/** The older turns as lines. A tool result is left out, and a tool call keeps only its name. */
function linesOf(messages: readonly Message[]): string[] {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === "user") lines.push(`User: ${messageText(m)}`);
    else if (m.role === "assistant") {
      const text = m.parts.map((p) => p.text).join("\n");
      if (text !== "") lines.push(`Assistant: ${text}`);
      for (const call of m.toolCalls ?? []) lines.push(`Assistant used tool ${call.name}`);
    }
  }
  return lines;
}

/**
 * When a summary is due, makes it with one model call. It never fails the strip: any failure (an error from the port, an
 * empty reply, a reply that holds tool calls) returns the input as it was, with the kind of the error. The text of the
 * conversation is not logged. Only the kind is.
 */
export const summarizeChat = defineStep({
  name: "api.chat.summarize",
  class: "api",
  input: PlannedSchema,
  output: SummarizedSchema,
  permissions: { reads: [], writes: [], storage: [] },
  errors: [],
  uses: ["llm"],
  sensitive: true,
  run: async (input, ctx) => {
    const { due } = input;
    if (due === null) return ok({ ...input, summary: null, failedKind: null });

    const lines = [...(due.previousSummary === null ? [] : [`Earlier summary: ${due.previousSummary}`]), ...linesOf(due.older)];
    if (lines.length === 0) return ok({ ...input, summary: null, failedKind: "empty" });

    const reply = await ctx.llm.complete({ system: SUMMARY_INSTRUCTION, prompt: lines.join("\n"), maxOutputTokens: SUMMARY_MAX_OUTPUT_TOKENS });
    const kind = !reply.ok ? reply.error.kind : reply.value.text.trim() === "" ? "empty" : reply.value.toolCalls.length > 0 ? "tool_calls" : null;
    if (kind !== null || !reply.ok) {
      ctx.log.debug(`summary failed: ${kind ?? "unexpected"}`);
      return ok({ ...input, summary: null, failedKind: kind ?? "unexpected" });
    }
    return ok({ ...input, summary: { text: reply.value.text.trim(), upToSeq: due.upToSeq }, failedKind: null });
  },
});
