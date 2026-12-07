// Request and reply shaping for the Anthropic Messages API (llm-text design, adapters table).

import type { z } from "zod";
import type { Tool, ToolCall } from "../../../ports/llm.ts";
import { asJson, count, toJsonSchema } from "../shared.ts";

/** The forced tool that carries a JSON answer. */
export const REPLY_TOOL = "reply";

type Parsed = { system?: string; prompt: string; maxOutputTokens: number; tools?: Tool[] };

export function buildBody(model: string, input: Parsed, schema?: z.ZodType): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    max_tokens: input.maxOutputTokens,
    messages: [{ role: "user", content: input.prompt }],
  };
  if (input.system) body.system = input.system;
  if (schema) {
    body.tools = [{ name: REPLY_TOOL, description: "Give the answer in this shape.", input_schema: toJsonSchema(schema) }];
    body.tool_choice = { type: "tool", name: REPLY_TOOL };
  } else if (input.tools && input.tools.length > 0) {
    body.tools = input.tools.map((t) => ({ name: t.name, description: t.description, input_schema: toJsonSchema(t.inputSchema) }));
  }
  return body;
}

export type ReadReply = { text: string; toolCalls: ToolCall[]; model: string | null; inputTokens: number; outputTokens: number };

export function readReply(raw: unknown): ReadReply {
  const body = asJson(raw);
  const blocks = (Array.isArray(body.content) ? body.content : []).map(asJson);
  const text = blocks.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text as string).join("");
  const toolCalls = blocks.filter((b) => b.type === "tool_use" && typeof b.name === "string").map((b) => ({ name: b.name as string, input: b.input ?? {} }));
  const usage = asJson(body.usage);
  return {
    text,
    toolCalls,
    model: typeof body.model === "string" && body.model !== "" ? body.model : null,
    inputTokens: count(usage.input_tokens),
    outputTokens: count(usage.output_tokens),
  };
}

