// Request and reply shaping for the OpenAI Chat Completions and Images APIs (llm-text and llm-media designs).

import type { z } from "zod";
import type { ImageSize, LlmImage, Message, Part, ToolCall } from "../../../ports/llm.ts";
import { asJson, count, fromBase64, toBase64, toJsonSchema } from "../shared.ts";
import type { NormalizedInput } from "../shared.ts";

type Item = Record<string, unknown>;

/** The file name sent with a PDF. The name the app gave is never sent. */
const PDF_NAME = "document.pdf";

function partItem(part: Part): Item {
  if (part.kind === "text") return { type: "text", text: part.text };
  const url = `data:${part.mimeType};base64,${toBase64(part.data)}`;
  return part.kind === "image" ? { type: "image_url", image_url: { url } } : { type: "file", file: { filename: PDF_NAME, file_data: url } };
}

/** One message with one text part stays a plain string, so a `prompt` call sends the same body as before. */
function content(parts: readonly Part[]): string | Item[] {
  const only = parts[0];
  return parts.length === 1 && only?.kind === "text" ? only.text : parts.map(partItem);
}

function messageItems(m: Message): Item[] {
  if (m.role === "user") return [{ role: "user", content: content(m.parts) }];
  if (m.role === "assistant") {
    const text = m.parts.map((p) => p.text).join("");
    const calls = (m.toolCalls ?? []).map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input) } }));
    return [{ role: "assistant", content: text === "" ? null : text, ...(calls.length > 0 ? { tool_calls: calls } : {}) }];
  }
  return m.results.map((r) => ({ role: "tool", tool_call_id: r.callId, content: JSON.stringify(r.result) }));
}

/**
 * `strict` is false on purpose: strict mode needs every field to be required, which would force every app schema to
 * use nullable fields. The caller's Zod schema is checked after the reply, so the full schema is always enforced.
 */
export function buildBody(model: string, input: NormalizedInput, schema?: z.ZodType): Record<string, unknown> {
  const messages = [...(input.system ? [{ role: "system", content: input.system }] : []), ...input.messages.flatMap(messageItems)];
  const body: Record<string, unknown> = { model, messages, max_completion_tokens: input.maxOutputTokens };
  if (schema) {
    body.response_format = { type: "json_schema", json_schema: { name: "reply", strict: false, schema: toJsonSchema(schema) } };
  } else if (input.tools && input.tools.length > 0) {
    body.tools = input.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: toJsonSchema(t.inputSchema) } }));
  }
  return body;
}

export type ReadReply = {
  text: string;
  refused: boolean;
  toolCalls: (Omit<ToolCall, "id"> & { id?: string })[];
  unreadableCalls: number;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
};

export function readReply(raw: unknown): ReadReply {
  const body = asJson(raw);
  const choice = asJson((Array.isArray(body.choices) ? body.choices : [])[0]);
  const message = asJson(choice.message);
  const toolCalls: ReadReply["toolCalls"] = [];
  let unreadableCalls = 0;
  for (const c of (Array.isArray(message.tool_calls) ? message.tool_calls : []).map(asJson)) {
    const fn = asJson(c.function);
    if (typeof fn.name !== "string" || typeof fn.arguments !== "string") {
      unreadableCalls += 1;
      continue;
    }
    try {
      toolCalls.push({ ...(typeof c.id === "string" ? { id: c.id } : {}), name: fn.name, input: JSON.parse(fn.arguments) });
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

const IMAGE_SIZES: Record<ImageSize, string> = { square: "1024x1024", portrait: "1024x1536", landscape: "1536x1024" };

export function buildImageBody(model: string, input: { prompt: string; count: number; size: ImageSize }): Record<string, unknown> {
  return { model, prompt: input.prompt, n: input.count, size: IMAGE_SIZES[input.size] };
}

/** The images of an Images API reply. `unreadable` counts entries with no usable base64 data. */
export function readImages(raw: unknown): { images: LlmImage[]; unreadable: number; inputTokens: number; outputTokens: number } {
  const body = asJson(raw);
  const images: LlmImage[] = [];
  let unreadable = 0;
  for (const item of (Array.isArray(body.data) ? body.data : []).map(asJson)) {
    const data = typeof item.b64_json === "string" ? fromBase64(item.b64_json) : null;
    if (data === null || data.length === 0) unreadable += 1;
    else images.push({ mimeType: "image/png", data });
  }
  const usage = asJson(body.usage);
  return { images, unreadable, inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens) };
}
