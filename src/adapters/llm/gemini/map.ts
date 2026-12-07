// Request and reply shaping for the Gemini generateContent API (llm-text design, adapters table).

import type { z } from "zod";
import type { Tool, ToolCall } from "../../../ports/llm.ts";
import { asJson, count, toJsonSchema } from "../shared.ts";

type Parsed = { system?: string; prompt: string; maxOutputTokens: number; tools?: Tool[] };

/** A tool's parameters. Gemini rejects an object schema with no properties, so a tool with none sends no parameters. */
function parametersOf(tool: Tool): Record<string, unknown> | undefined {
  const schema = toJsonSchema(tool.inputSchema, "gemini");
  const properties = asJson(schema.properties);
  return Object.keys(properties).length === 0 ? undefined : schema;
}

export function buildBody(input: Parsed, schema?: z.ZodType): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = { maxOutputTokens: input.maxOutputTokens };
  const body: Record<string, unknown> = { contents: [{ role: "user", parts: [{ text: input.prompt }] }], generationConfig };
  if (input.system) body.systemInstruction = { parts: [{ text: input.system }] };
  if (schema) {
    generationConfig.responseMimeType = "application/json";
    generationConfig.responseSchema = toJsonSchema(schema, "gemini");
  } else if (input.tools && input.tools.length > 0) {
    body.tools = [{ functionDeclarations: input.tools.map((t) => ({ name: t.name, description: t.description, ...(parametersOf(t) ? { parameters: parametersOf(t) } : {}) })) }];
  }
  return body;
}

export type ReadReply = { text: string; blocked: boolean; toolCalls: ToolCall[]; model: string | null; inputTokens: number; outputTokens: number };

export function readReply(raw: unknown): ReadReply {
  const body = asJson(raw);
  const candidate = asJson((Array.isArray(body.candidates) ? body.candidates : [])[0]);
  const parts = (Array.isArray(asJson(candidate.content).parts) ? (asJson(candidate.content).parts as unknown[]) : []).map(asJson);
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
