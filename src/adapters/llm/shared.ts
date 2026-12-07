// Code the Llm adapters share (llm-text design "Shared code"). Each adapter calls its provider with plain `fetch`.
// Nothing here ever receives a prompt, a reply, a tool input or a key into a log entry or an error message.

import { z } from "zod";
import { portError } from "../../lib/port-error.ts";
import { err, ok } from "../../lib/result.ts";
import type { Result } from "../../lib/result.ts";
import type { LlmUsage, Tool, ToolCall } from "../../ports/llm.ts";
import type { Logger } from "../../ports/logger.ts";

type Json = Record<string, unknown>;

export const asJson = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});

/** A token count from a provider, as a safe integer. Anything else counts as 0. */
export const count = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0);

/** `fetch` with a time limit. A failure to reach the provider, or a timeout, is a retryable `network` error. */
export async function fetchWithTimeout(adapter: string, doFetch: typeof fetch, url: string, init: RequestInit, timeoutMs: number): Promise<Result<Response>> {
  try {
    return ok(await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }));
  } catch (thrown) {
    return err(portError("network", `llm/${adapter}`, `could not reach the model provider (${thrown instanceof Error ? thrown.name : "error"})`, { retryable: true }));
  }
}

/** The error for a reply that is not JSON, or does not pass the schema. Not retryable. Holds no reply text. */
export const invalidOutput = (adapter: string) => portError("upstream", `llm/${adapter}`, "invalid_output: the reply is not JSON that passes the schema");

const FENCE = /^```(?:json)?\s*([\s\S]*?)\s*```$/;

/** Reads reply text as JSON and checks it with the caller's schema. A ```json fence around the text is tolerated. */
export function parseJsonReply<T>(adapter: string, text: string, schema: z.ZodType<T>): Result<T> {
  const trimmed = text.trim();
  const body = FENCE.exec(trimmed)?.[1] ?? trimmed;
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return err(invalidOutput(adapter));
  }
  const checked = schema.safeParse(raw);
  return checked.success ? ok(checked.data) : err(invalidOutput(adapter));
}

/** Keeps the calls for names that were offered. The rest are dropped and counted. */
export function keepOfferedCalls(calls: readonly ToolCall[], tools: readonly Tool[] | undefined): { calls: ToolCall[]; dropped: number } {
  const offered = new Set((tools ?? []).map((t) => t.name));
  const kept = calls.filter((c) => offered.has(c.name));
  return { calls: kept, dropped: calls.length - kept.length };
}

export const usageOf = (inputTokens: unknown, outputTokens: unknown, droppedToolCalls = 0): LlmUsage => ({
  inputTokens: count(inputTokens),
  outputTokens: count(outputTokens),
  droppedToolCalls,
});

/** The one log entry per call: adapter, model, token counts, duration and result. Takes no prompt, no reply, no tool input. */
export function logCall(logger: Logger | undefined, adapter: string, model: string, usage: LlmUsage | null, ms: number, result: string): void {
  logger?.log({
    stripId: "",
    step: `adapter:llm/${adapter}`,
    class: "api",
    phase: "debug",
    source: "api",
    data: { adapter, model, inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0, ms: Math.round(ms), result },
  });
}

export type JsonSchemaDialect = "standard" | "gemini";

// The keywords Gemini's `responseSchema` accepts. Anything else is removed. The Zod check after the reply still
// enforces the full schema, so a schema can be looser at the provider than in Zod, never the other way round.
const GEMINI_KEYS = new Set(["type", "format", "description", "nullable", "enum", "properties", "required", "items", "minItems", "maxItems", "anyOf", "minimum", "maximum"]);

function forGemini(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(forGemini);
  if (typeof node !== "object" || node === null) return node;
  const input = { ...(node as Json) };
  if ("const" in input) {
    input.enum = [input.const];
    delete input.const;
  }
  if (Array.isArray(input.type)) {
    const types = input.type.filter((t) => t !== "null");
    if (types.length !== input.type.length) input.nullable = true;
    input.type = types.length === 1 ? types[0] : types;
  }
  const out: Json = {};
  for (const [key, value] of Object.entries(input)) {
    if (!GEMINI_KEYS.has(key)) continue;
    if (key === "properties") {
      out[key] = Object.fromEntries(Object.entries(asJson(value)).map(([k, v]) => [k, forGemini(v)]));
    } else {
      out[key] = forGemini(value);
    }
  }
  return out;
}

/** A JSON Schema for a Zod schema, using Zod's own converter. The `gemini` dialect keeps only what Gemini accepts. */
export function toJsonSchema(schema: z.ZodType, dialect: JsonSchemaDialect = "standard"): Json {
  const json = asJson(z.toJSONSchema(schema));
  delete json.$schema;
  return dialect === "gemini" ? asJson(forGemini(json)) : json;
}
