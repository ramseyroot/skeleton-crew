// Llm port (llm-text spec, requirements 1 to 3, design "Port").
//
// Semantics:
// - `complete` turns a prompt into text, and may return tool calls. `completeJson` turns a prompt into a value that
//   has passed a Zod schema the caller gives. The port never parses the text for meaning, never runs a tool and never
//   acts on a reply. The caller does that. Model output is data, never instructions.
// - `maxOutputTokens` and `timeoutMs` are positive integers. `timeoutMs` defaults to 8000. A bad input returns a
//   `validation` error.
// - A reply that is not JSON, or does not pass the schema, is an `upstream` error that is not retryable and whose
//   message starts with `invalid_output:`. The message never holds reply text.
// - `completeJson` does not take tools: it returns a validation error when `tools` is given.
// - Tools are offered by name. The model may answer with tool calls: `{ name, input }`. A call for a name that was not
//   offered is dropped and counted in `usage.droppedToolCalls`. Running a call is `runToolCall` (src/lib/tool-call.ts).
// - There is no retry in an adapter. The caller decides.
// - The reply carries the model name and the token counts, so a caller can meter use.
// - No secret and no prompt, reply or tool input ever appears in an error message or a log entry.
//
// Adapters: canned (offline, fixed answers by rule), anthropic, openai, gemini (each plain `fetch`, no provider package).
//
// An app writes its own reply schema, so its replies fit its UI. The skeleton holds no reply format. Example:
//
//   const Block = z.discriminatedUnion("kind", [
//     z.object({ kind: z.literal("text"), text: z.string() }),
//     z.object({ kind: z.literal("list"), title: z.string(), items: z.array(z.string()) }),
//     z.object({ kind: z.literal("card"), title: z.string(), body: z.string() }),
//     z.object({ kind: z.literal("action"), tool: z.string(), label: z.string() }),
//   ]);
//   const Reply = z.object({ blocks: z.array(Block).min(1) });
//   await llm.completeJson({ prompt, maxOutputTokens: 600 }, Reply);

import { z } from "zod";
import type { Result } from "../lib/result.ts";

export const DEFAULT_LLM_TIMEOUT_MS = 8000;

/** Letters, digits and underscores, starting with a letter: accepted as a tool name by every provider. */
export const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export type Tool = {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  /** True only for a tool that changes nothing. */
  readOnly: boolean;
  /** True when a person must say yes before the tool runs. Always true unless `readOnly` is true. */
  confirm: boolean;
};

export type ToolCall = { name: string; input: unknown };

export const ToolSchema = z
  .custom<Tool>((value) => {
    if (typeof value !== "object" || value === null) return false;
    const t = value as Partial<Tool>;
    return (
      typeof t.name === "string" &&
      TOOL_NAME.test(t.name) &&
      typeof t.description === "string" &&
      t.description !== "" &&
      t.inputSchema instanceof z.ZodType &&
      typeof t.readOnly === "boolean" &&
      typeof t.confirm === "boolean" &&
      (t.readOnly || t.confirm)
    );
  }, "not a valid tool: build it with defineTool");

/**
 * Builds a tool. `confirm` is true unless the tool is read-only. A tool that is not read-only cannot be made with
 * `confirm: false`: this throws, because it is a mistake in the code, found when the tool is defined.
 */
export function defineTool(input: { name: string; description: string; inputSchema: z.ZodType; readOnly?: boolean; confirm?: boolean }): Tool {
  const readOnly = input.readOnly === true;
  if (!TOOL_NAME.test(input.name)) throw new Error(`tool name "${input.name}" must be letters, digits and underscores, starting with a letter`);
  if (input.description.trim() === "") throw new Error(`tool "${input.name}" needs a description`);
  if (!readOnly && input.confirm === false) throw new Error(`tool "${input.name}" is not read-only, so it must keep confirm: true`);
  return { name: input.name, description: input.description, inputSchema: input.inputSchema, readOnly, confirm: readOnly ? (input.confirm ?? false) : true };
}

export const LlmInputSchema = z.object({
  system: z.string().min(1).optional(),
  prompt: z.string().min(1),
  maxOutputTokens: z.number().int().positive(),
  timeoutMs: z.number().int().positive().default(DEFAULT_LLM_TIMEOUT_MS),
  tools: z.array(ToolSchema).optional(),
});

/** What a caller passes. `timeoutMs` may be left out. */
export type LlmInput = z.input<typeof LlmInputSchema>;

export type LlmUsage = { inputTokens: number; outputTokens: number; droppedToolCalls: number };

export type LlmReply = { text: string; toolCalls: ToolCall[]; model: string; usage: LlmUsage };

export type LlmJsonReply<T> = { value: T; model: string; usage: LlmUsage };

export interface Llm {
  /** Adapter name: "canned" | "anthropic" | "openai" | "gemini". */
  readonly name: string;
  complete(input: LlmInput): Promise<Result<LlmReply>>;
  completeJson<T>(input: LlmInput, schema: z.ZodType<T>): Promise<Result<LlmJsonReply<T>>>;
}
