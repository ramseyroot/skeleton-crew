// Request and reply shaping for the OpenAI Chat Completions API (llm-text design, adapters table).

import type { z } from "zod";
import type { Tool, ToolCall } from "../../../ports/llm.ts";
import { asJson, count, toJsonSchema } from "../shared.ts";

type Parsed = { system?: string; prompt: string; maxOutputTokens: number; tools?: Tool[] };

/**
 * `strict` is false on purpose: strict mode needs every field to be required, which would force every app schema to
 * use nullable fields. The caller's Zod schema is checked after the reply, so the full schema is always enforced.
 */
export function buildBody(model: string, input: Parsed, schema?: z.ZodType): Record<string, unknown> {
  const messages = [...(input.system ? [{ role: "system", content: input.system }] : []), { role: "user", content: input.prompt }];
  const body: Record<string, unknown> = { model, messages, max_completion_tokens: input.maxOutputTokens };
  if (schema) {
    body.response_format = { type: "json_schema", json_schema: { name: "reply", strict: false, schema: toJsonSchema(schema) } };
  } else if (input.tools && input.tools.length > 0) {
    body.tools = input.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: toJsonSchema(t.inputSchema) } }));
  }
  return body;
}

export type ReadReply = { text: string; refused: boolean; toolCalls: ToolCall[]; unreadableCalls: number; model: string | null; inputTokens: number; outputTokens: number };

export function readReply(raw: unknown): ReadReply {
  const body = asJson(raw);
  const choice = asJson((Array.isArray(body.choices) ? body.choices : [])[0]);
  const message = asJson(choice.message);
  const toolCalls: ToolCall[] = [];
  let unreadableCalls = 0;
  for (const c of (Array.isArray(message.tool_calls) ? message.tool_calls : []).map(asJson)) {
    const fn = asJson(c.function);
    if (typeof fn.name !== "string" || typeof fn.arguments !== "string") {
      unreadableCalls += 1;
      continue;
    }
    try {
      toolCalls.push({ name: fn.name, input: JSON.parse(fn.arguments) });
    } catch {
      unreadableCalls += 1;
    }
  }
  const usage = asJson(body.usage);
  return {
    text: typeof message.content === "string" ? message.content : "",
    refused: typeof message.refusal === "string" && message.refusal !== "",
    toolCalls,
    unreadableCalls,
    model: typeof body.model === "string" && body.model !== "" ? body.model : null,
    inputTokens: count(usage.prompt_tokens),
    outputTokens: count(usage.completion_tokens),
  };
}
