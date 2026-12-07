import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { defineTool } from "../../../ports/llm.ts";
import { createFixedClock } from "../../clock/fixed/index.ts";
import { createMemoryLogger } from "../../logger/memory/index.ts";
import { STATUS_TABLE, kindForStatus } from "./errors.ts";
import { createGeminiLlm } from "./index.ts";
import type { GeminiConfig } from "./index.ts";

const KEY = "AIza-test-key";
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trim();
const base = { maxOutputTokens: 100 };
const Reply = z.object({ blocks: z.array(z.object({ kind: z.string(), text: z.string().max(200) })) });
const lookUp = defineTool({ name: "look_up", description: "Reads.", inputSchema: z.object({ q: z.string() }), readOnly: true });
const noArgs = defineTool({ name: "refresh", description: "Reads.", inputSchema: z.object({}), readOnly: true });

type Answer = { status: number; body: string } | Error;
type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function fakeFetch(answers: Answer[]) {
  const calls: Call[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    const a = answers.shift() ?? { status: 500, body: "{}" };
    if (a instanceof Error) throw a;
    return new Response(a.body, { status: a.status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

function make(answers: Answer[], extra: Partial<GeminiConfig> = {}) {
  const net = fakeFetch(answers);
  const made = createGeminiLlm({ apiKey: KEY, model: "gemini-test-flash", fetch: net.f, ...extra });
  assert.ok(made.ok);
  return { llm: made.ok ? made.value : (undefined as never), calls: net.calls };
}

test("gemini: creation fails when the key or the model is missing or the model name is not plain", () => {
  for (const config of [{ apiKey: "", model: "m" }, { apiKey: KEY, model: " " }, { apiKey: KEY, model: "a/b?x=1" }]) {
    const r = createGeminiLlm(config);
    assert.equal(!r.ok && r.error.kind, "validation");
    assert.doesNotMatch(!r.ok ? r.error.message : "", /AIza/);
  }
});

test("gemini: complete sends the key in a header, never the URL, and reads text and token counts", async () => {
  const { llm, calls } = make([{ status: 200, body: fixture("text.json") }]);
  const r = await llm.complete({ ...base, system: "Be brief.", prompt: "Hi" });
  assert.deepEqual(r.ok && [r.value.text, r.value.model, r.value.usage], ["Hello from the model.", "gemini-test-flash", { inputTokens: 12, outputTokens: 7, droppedToolCalls: 0 }]);
  assert.equal(calls[0]?.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-test-flash:generateContent");
  assert.equal(calls[0]?.headers["x-goog-api-key"], KEY);
  assert.equal(calls[0]?.url.includes(KEY), false);
  assert.deepEqual(calls[0]?.body.systemInstruction, { parts: [{ text: "Be brief." }] });
  assert.deepEqual(calls[0]?.body.generationConfig, { maxOutputTokens: 100 });
});

test("gemini: tool calls come back as data, an unoffered call is dropped and counted, a tool with no fields sends no parameters", async () => {
  const { llm, calls } = make([{ status: 200, body: fixture("tool-calls.json") }]);
  const r = await llm.complete({ ...base, prompt: "find rice", tools: [lookUp, noArgs] });
  assert.deepEqual(r.ok && r.value.toolCalls, [{ id: "call_1", name: "look_up", input: { q: "rice" } }]);
  assert.equal(r.ok && r.value.usage.droppedToolCalls, 1);
  const declared = (calls[0]?.body.tools as Array<{ functionDeclarations: Array<{ name: string; parameters?: { type: string } }> }>)[0]?.functionDeclarations;
  assert.deepEqual([declared?.[0]?.name, declared?.[0]?.parameters?.type, declared?.[1]?.name, declared?.[1]?.parameters], ["look_up", "object", "refresh", undefined]);
});

test("gemini: completeJson asks for a JSON reply with a Gemini-safe schema and checks the value", async () => {
  const { llm, calls } = make([{ status: 200, body: fixture("json-reply.json") }]);
  const r = await llm.completeJson({ ...base, prompt: "Hi" }, Reply);
  assert.deepEqual(r.ok && r.value.value, { blocks: [{ kind: "text", text: "Hi" }] });
  const config = calls[0]?.body.generationConfig as { responseMimeType: string; responseSchema: Record<string, unknown> };
  assert.equal(config.responseMimeType, "application/json");
  assert.equal(config.responseSchema.type, "object");
  assert.equal("additionalProperties" in config.responseSchema, false);
  assert.doesNotMatch(JSON.stringify(config.responseSchema), /maxLength|\$schema/);
});

test("gemini: a reply that fails the schema or is not JSON is invalid_output, and a blocked prompt is upstream, with no reply text", async () => {
  for (const name of ["json-wrong.json", "text.json"]) {
    const r = await make([{ status: 200, body: fixture(name) }]).llm.completeJson({ ...base, prompt: "Hi" }, Reply);
    assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], ["upstream", false]);
    assert.match(!r.ok ? r.error.message : "", /^invalid_output:/);
    assert.doesNotMatch(!r.ok ? r.error.message : "", /unexpected|Hello/);
  }
  const blocked = await make([{ status: 200, body: fixture("blocked.json") }]).llm.complete({ ...base, prompt: "Hi" });
  assert.deepEqual(!blocked.ok && [blocked.error.kind, blocked.error.retryable], ["upstream", false]);
});

test("gemini: completeJson refuses tools and a schema that is not an object, without calling the provider", async () => {
  const { llm, calls } = make([]);
  const a = await llm.completeJson({ ...base, prompt: "x", tools: [lookUp] }, Reply);
  const b = await llm.completeJson({ ...base, prompt: "x" }, z.array(z.string()));
  assert.deepEqual([!a.ok && a.error.kind, !b.ok && b.error.kind], ["validation", "validation"]);
  assert.equal(calls.length, 0);
});

test("gemini: every row of the status table maps to its kind and retry flag", async () => {
  for (const row of STATUS_TABLE) {
    for (const status of row.statuses) {
      const r = await make([{ status, body: '{"error":{"message":"SECRET PROVIDER TEXT"}}' }]).llm.complete({ ...base, prompt: "Hi" });
      assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], [row.kind, row.retryable], `${row.name} ${status}`);
      assert.doesNotMatch(!r.ok ? r.error.message : "", /SECRET/);
    }
  }
  assert.deepEqual(kindForStatus(418), { kind: "unexpected", retryable: false });
});

test("gemini: a network failure is retryable, and an unreadable or empty reply is upstream and not retryable", async () => {
  const a = await make([new Error(`down ${KEY}`)]).llm.complete({ ...base, prompt: "Hi" });
  assert.deepEqual(!a.ok && [a.error.kind, a.error.retryable], ["network", true]);
  assert.doesNotMatch(!a.ok ? a.error.message : "", /AIza/);
  for (const body of ["not json", "{}"]) {
    const r = await make([{ status: 200, body }]).llm.complete({ ...base, prompt: "Hi" });
    assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], ["upstream", false]);
  }
});

test("gemini: a bad input is a validation error and nothing is sent", async () => {
  const { llm, calls } = make([]);
  const r = await llm.complete({ prompt: "", maxOutputTokens: 5 });
  assert.equal(!r.ok && r.error.kind, "validation");
  assert.equal(calls.length, 0);
});

test("gemini: one log entry per call, with no prompt, reply, tool input or key", async () => {
  const logger = createMemoryLogger({ env: "prod", clock: createFixedClock() });
  const { llm } = make([{ status: 200, body: fixture("text.json") }], { logger });
  await llm.complete({ ...base, prompt: "PRIVATE PROMPT" });
  assert.equal(logger.entries.length, 1);
  assert.doesNotMatch(JSON.stringify(logger.entries[0]), /PRIVATE|Hello from|AIza/);
  assert.deepEqual(logger.entries[0]?.data, { adapter: "gemini", model: "gemini-test-flash", inputTokens: 12, outputTokens: 7, ms: logger.entries[0]?.data?.ms, result: "ok" });
});
