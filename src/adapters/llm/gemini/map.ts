// Request and reply shaping for the Gemini generateContent API (llm-text and llm-media designs, adapters table).

import type { z } from "zod";
import type { ImageSize, LlmImage, Message, Part, Tool, ToolCall } from "../../../ports/llm.ts";
import { asJson, count, fromBase64, toBase64, toJsonSchema } from "../shared.ts";
import type { NormalizedInput } from "../shared.ts";

type Item = Record<string, unknown>;

/** A tool's parameters. Gemini rejects an object schema with no properties, so a tool with none sends no parameters. */
function parametersOf(tool: Tool): Record<string, unknown> | undefined {
  const schema = toJsonSchema(tool.inputSchema, "gemini");
  const properties = asJson(schema.properties);
  return Object.keys(properties).length === 0 ? undefined : schema;
}

function partItem(part: Part): Item {
  return part.kind === "text" ? { text: part.text } : { inlineData: { mimeType: part.mimeType, data: toBase64(part.data) } };
}

function contentOf(m: Message): Item {
  if (m.role === "user") return { role: "user", parts: m.parts.map(partItem) };
  if (m.role === "assistant") {
    return { role: "model", parts: [...m.parts.map(partItem), ...(m.toolCalls ?? []).map((c) => ({ functionCall: { name: c.name, args: c.input } }))] };
  }
  // Gemini matches a result to its call by name, and wants an object as the response.
  return { role: "user", parts: m.results.map((r) => ({ functionResponse: { name: r.name, response: r.isError ? { error: r.result } : { result: r.result } } })) };
}

export function buildBody(input: NormalizedInput, schema?: z.ZodType): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = { maxOutputTokens: input.maxOutputTokens };
  const body: Record<string, unknown> = { contents: input.messages.map(contentOf), generationConfig };
  if (input.system) body.systemInstruction = { parts: [{ text: input.system }] };
  if (schema) {
    generationConfig.responseMimeType = "application/json";
    generationConfig.responseSchema = toJsonSchema(schema, "gemini");
  } else if (input.tools && input.tools.length > 0) {
    body.tools = [{ functionDeclarations: input.tools.map((t) => ({ name: t.name, description: t.description, ...(parametersOf(t) ? { parameters: parametersOf(t) } : {}) })) }];
  }
  return body;
}

export type ReadReply = { text: string; blocked: boolean; toolCalls: Omit<ToolCall, "id">[]; model: string | null; inputTokens: number; outputTokens: number };

function partsOf(raw: unknown): { body: Item; parts: Item[] } {
  const body = asJson(raw);
  const candidate = asJson((Array.isArray(body.candidates) ? body.candidates : [])[0]);
  const content = asJson(candidate.content);
  return { body, parts: (Array.isArray(content.parts) ? content.parts : []).map(asJson) };
}

export function readReply(raw: unknown): ReadReply {
  const { body, parts } = partsOf(raw);
  const text = parts.filter((p) => typeof p.text === "string").map((p) => p.text as string).join("");
  const toolCalls = parts
    .map((p) => asJson(p.functionCall))
    .filter((c) => typeof c.name === "string")
    .map((c) => ({ name: c.name as string, input: c.args ?? {} }));
  const usage = asJson(body.usageMetadata);
  return {
    text,
    blocked: typeof asJson(body.promptFeedback).blockReason === "string",
    toolCalls,
    model: typeof body.modelVersion === "string" && body.modelVersion !== "" ? body.modelVersion : null,
    inputTokens: count(usage.promptTokenCount),
    outputTokens: count(usage.candidatesTokenCount),
  };
}

const ASPECT_RATIOS: Record<ImageSize, string> = { square: "1:1", portrait: "2:3", landscape: "3:2" };

export function buildImageBody(input: { prompt: string; size: ImageSize }): Record<string, unknown> {
  return {
    contents: [{ role: "user", parts: [{ text: input.prompt }] }],
    generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: ASPECT_RATIOS[input.size] } },
  };
}

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/** The images of a reply. `unreadable` counts inline data that is not a PNG, JPEG or WebP image, or not base64. */
export function readImages(raw: unknown): { images: LlmImage[]; unreadable: number; inputTokens: number; outputTokens: number } {
  const { body, parts } = partsOf(raw);
  const images: LlmImage[] = [];
  let unreadable = 0;
  for (const inline of parts.map((p) => asJson(p.inlineData)).filter((i) => Object.keys(i).length > 0)) {
    const mimeType = IMAGE_TYPES.find((t) => t === inline.mimeType);
    const data = typeof inline.data === "string" ? fromBase64(inline.data) : null;
    if (!mimeType || data === null || data.length === 0) unreadable += 1;
    else images.push({ mimeType, data });
  }
  const usage = asJson(body.usageMetadata);
  return { images, unreadable, inputTokens: count(usage.promptTokenCount), outputTokens: count(usage.candidatesTokenCount) };
}
