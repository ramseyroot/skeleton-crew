// Code the Llm adapters share (llm-text design "Shared code"). Each adapter calls its provider with plain `fetch`.
// Nothing here ever receives a prompt, a reply, a tool input or a key into a log entry or an error message.

import { z } from "zod";
import { portError } from "../../lib/port-error.ts";
import { err, ok } from "../../lib/result.ts";
import type { Result } from "../../lib/result.ts";
import type { LlmInputSchema, LlmUsage, Message, PartKind, Tool } from "../../ports/llm.ts";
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
export function keepOfferedCalls<T extends { name: string }>(calls: readonly T[], tools: readonly Tool[] | undefined): { calls: T[]; dropped: number } {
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
export function logCall(logger: Logger | undefined, adapter: string, model: string, usage: LlmUsage | null, ms: number, result: string, extra?: Record<string, number>): void {
  logger?.log({
    stripId: "",
    step: `adapter:llm/${adapter}`,
    class: "api",
    phase: "debug",
    source: "api",
    data: { adapter, model, inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0, ms: Math.round(ms), result, ...extra },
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

// ---- input forms, media and chat (llm-media design, "Shared code") ----

export type NormalizedInput = { system?: string; messages: Message[]; maxOutputTokens: number; timeoutMs: number; tools?: Tool[] };

/** The checked input as one message list. A `prompt` becomes one user message, and `parts` become one user message. */
export function normalizeInput(data: z.output<typeof LlmInputSchema>): NormalizedInput {
  const messages: Message[] =
    data.prompt !== undefined
      ? [{ role: "user", parts: [{ kind: "text", text: data.prompt }] }]
      : data.parts !== undefined
        ? [{ role: "user", parts: data.parts as Extract<Message, { role: "user" }>["parts"] }]
        : ((data.messages ?? []) as Message[]);
  return { ...(data.system !== undefined ? { system: data.system } : {}), messages, maxOutputTokens: data.maxOutputTokens, timeoutMs: data.timeoutMs, ...(data.tools ? { tools: data.tools } : {}) };
}

/** The `validation` error for an input that failed the schema. Only our own fixed texts are kept, never an input value. */
export function inputError(adapter: string, error: z.ZodError) {
  const fixed = [...new Set(error.issues.filter((i) => i.code === "custom").map((i) => i.message))];
  return portError("validation", `llm/${adapter}`, fixed.length > 0 ? `the input is not valid: ${fixed.join("; ")}` : "the input is not valid");
}

/** A `validation` error when a message holds a part kind the adapter cannot send, otherwise null. */
export function checkAccepts(adapter: string, accepts: readonly PartKind[], messages: readonly Message[]) {
  for (const m of messages) {
    if (m.role !== "user") continue;
    for (const p of m.parts) if (!accepts.includes(p.kind)) return portError("validation", `llm/${adapter}`, `this adapter does not accept ${p.kind} parts`);
  }
  return null;
}

/** Base64 of bytes, in chunks, with `btoa`: it works on Cloudflare Workers and on Node. */
export function toBase64(data: Uint8Array): string {
  let out = "";
  for (let i = 0; i < data.length; i += 0x8000) out += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(out);
}

/** The number of media parts and their total bytes, for the log entry. */
export function mediaStats(messages: readonly Message[]): { parts: number; bytes: number } {
  let parts = 0;
  let bytes = 0;
  for (const m of messages) {
    if (m.role !== "user") continue;
    for (const p of m.parts) {
      if (p.kind === "text") continue;
      parts += 1;
      bytes += p.data.length;
    }
  }
  return { parts, bytes };
}

/** The log fields for media, only when the call has media, so a call without media logs as before. */
export function mediaLog(messages: readonly Message[]): Record<string, number> | undefined {
  const s = mediaStats(messages);
  return s.parts > 0 ? { parts: s.parts, mediaBytes: s.bytes } : undefined;
}

/** The text parts of the user and assistant messages joined by a line break. Used by the canned adapter to match rules. */
export function textOf(messages: readonly Message[]): string {
  const texts: string[] = [];
  for (const m of messages) {
    if (m.role === "tool") continue;
    for (const p of m.parts) if (p.kind === "text") texts.push(p.text);
  }
  return texts.join("\n");
}

/** Bytes from base64 text, or null when the text is not base64. Used for images a provider returns. */
export function fromBase64(text: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Gives `call_<n>` to a call with no id (Gemini sends none), and keeps every id in the reply unique. */
export function ensureCallIds<T extends { name: string; id?: string }>(calls: readonly T[]): (T & { id: string })[] {
  const seen = new Set<string>();
  return calls.map((c, i) => {
    let id = c.id && !seen.has(c.id) ? c.id : `call_${i + 1}`;
    while (seen.has(id)) id = `${id}_`;
    seen.add(id);
    return { ...c, id };
  });
}
