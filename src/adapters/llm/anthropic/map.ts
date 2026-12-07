// Request and reply shaping for the Anthropic Messages API (llm-text and llm-media designs, adapters table).

import type { z } from "zod";
import type { Message, Part, TextPart, ToolCall } from "../../../ports/llm.ts";
import { asJson, count, toBase64, toJsonSchema } from "../shared.ts";
import type { NormalizedInput } from "../shared.ts";

/** The forced tool that carries a JSON answer. */
export const REPLY_TOOL = "reply";

type Block = Record<string, unknown>;

function partBlock(part: Part): Block {
  if (part.kind === "text") return { type: "text", text: part.text };
  const source = { type: "base64", media_type: part.mimeType, data: toBase64(part.data) };
  return part.kind === "image" ? { type: "image", source } : { type: "document", source };
}

/** A message with one text part and nothing else stays a plain string, so a `prompt` call sends the same body as before. */
function content(parts: readonly Part[], extra: Block[] = []): string | Block[] {
  const only = parts[0];
  if (parts.length === 1 && only?.kind === "text" && extra.length === 0) return only.text;
  return [...parts.map(partBlock), ...extra];
}

function messageBody(m: Message): Block {
  if (m.role === "user") return { role: "user", content: content(m.parts) };
  if (m.role === "assistant") {
    const calls = (m.toolCalls ?? []).map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.input }));
    return { role: "assistant", content: content(m.parts as TextPart[], calls) };
  }
  return {
    role: "user",
    content: m.results.map((r) => ({ type: "tool_result", tool_use_id: r.callId, content: JSON.stringify(r.result), ...(r.isError ? { is_error: true } : {}) })),
  };
}

export function buildBody(model: string, input: NormalizedInput, schema?: z.ZodType): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    max_tokens: input.maxOutputTokens,
    messages: input.messages.map(messageBody),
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

export type ReadReply = { text: string; toolCalls: (Omit<ToolCall, "id"> & { id?: string })[]; model: string | null; inputTokens: number; outputTokens: number };

export function readReply(raw: unknown): ReadReply {
  const body = asJson(raw);
  const blocks = (Array.isArray(body.content) ? body.content : []).map(asJson);
  const text = blocks.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text as string).join("");
  const toolCalls = blocks
    .filter((b) => b.type === "tool_use" && typeof b.name === "string")
    .map((b) => ({ ...(typeof b.id === "string" ? { id: b.id } : {}), name: b.name as string, input: b.input ?? {} }));
  const usage = asJson(body.usage);
  return {
    text,
    toolCalls,
    model: typeof body.model === "string" && body.model !== "" ? body.model : null,
    inputTokens: count(usage.input_tokens),
    outputTokens: count(usage.output_tokens),
  };
}
