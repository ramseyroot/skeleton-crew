import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { defineTool } from "../../../ports/llm.ts";
import { createFixedClock } from "../../clock/fixed/index.ts";
import { createMemoryLogger } from "../../logger/memory/index.ts";
import { STATUS_TABLE, kindForStatus } from "./errors.ts";
import { createOpenAiLlm } from "./index.ts";
import type { OpenAiConfig } from "./index.ts";

const KEY = "sk-openai-test-key";
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trim();
const base = { maxOutputTokens: 100 };
const Reply = z.object({ blocks: z.array(z.object({ kind: z.string(), text: z.string() })) });
const lookUp = defineTool({ name: "look_up", description: "Reads.", inputSchema: z.object({ q: z.string() }), readOnly: true });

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

function make(answers: Answer[], extra: Partial<OpenAiConfig> = {}) {
  const net = fakeFetch(answers);
  const made = createOpenAiLlm({ apiKey: KEY, model: "gpt-test-mini", fetch: net.f, ...extra });
  assert.ok(made.ok);
  return { llm: made.ok ? made.value : (undefined as never), calls: net.calls };
}

test("openai: creation fails when the key or the model is missing, and the message holds no secret", () => {
  for (const config of [{ apiKey: "", model: "m" }, { apiKey: KEY, model: " " }]) {
    const r = createOpenAiLlm(config);
    assert.equal(!r.ok && r.error.kind, "validation");
    assert.doesNotMatch(!r.ok ? r.error.message : "", /sk-openai/);
  }
});

test("openai: complete sends the key as a bearer header and reads text and token counts", async () => {
  const { llm, calls } = make([{ status: 200, body: fixture("text.json") }]);
  const r = await llm.complete({ ...base, system: "Be brief.", prompt: "Hi" });
  assert.deepEqual(r.ok && [r.value.text, r.value.model, r.value.usage], ["Hello from the model.", "gpt-test-mini", { inputTokens: 12, outputTokens: 7, droppedToolCalls: 0 }]);
  assert.equal(calls[0]?.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(calls[0]?.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(calls[0]?.body.messages, [{ role: "system", content: "Be brief." }, { role: "user", content: "Hi" }]);
  assert.equal(calls[0]?.body.max_completion_tokens, 100);
  assert.equal(calls[0]?.url.includes(KEY), false);
});

test("openai: tool calls come back as data, and unoffered or unreadable calls are dropped and counted", async () => {
  const { llm, calls } = make([{ status: 200, body: fixture("tool-calls.json") }]);
  const r = await llm.complete({ ...base, prompt: "find rice", tools: [lookUp] });
  assert.deepEqual(r.ok && r.value.toolCalls, [{ id: "call_01", name: "look_up", input: { q: "rice" } }]);
  assert.equal(r.ok && r.value.usage.droppedToolCalls, 2);
  const sent = calls[0]?.body.tools as Array<{ type: string; function: { name: string; parameters: { type: string } } }>;
  assert.deepEqual([sent[0]?.type, sent[0]?.function.name, sent[0]?.function.parameters.type], ["function", "look_up", "object"]);
});

test("openai: completeJson asks for a JSON schema reply and checks the value", async () => {
  const { llm, calls } = make([{ status: 200, body: fixture("json-reply.json") }]);
  const r = await llm.completeJson({ ...base, prompt: "Hi" }, Reply);
  assert.deepEqual(r.ok && r.value.value, { blocks: [{ kind: "text", text: "Hi" }] });
  const format = calls[0]?.body.response_format as { type: string; json_schema: { name: string; strict: boolean; schema: { type: string } } };
  assert.deepEqual([format.type, format.json_schema.name, format.json_schema.strict, format.json_schema.schema.type], ["json_schema", "reply", false, "object"]);
});

test("openai: a reply that fails the schema, is not JSON or is a refusal is invalid_output or upstream, with no reply text", async () => {
  for (const name of ["json-wrong.json", "text.json"]) {
    const { llm } = make([{ status: 200, body: fixture(name) }]);
    const r = await llm.completeJson({ ...base, prompt: "Hi" }, Reply);
    assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], ["upstream", false]);
    assert.match(!r.ok ? r.error.message : "", /^invalid_output:/);
    assert.doesNotMatch(!r.ok ? r.error.message : "", /unexpected|Hello/);
  }
  const refused = await make([{ status: 200, body: fixture("refusal.json") }]).llm.complete({ ...base, prompt: "Hi" });
  assert.deepEqual(!refused.ok && [refused.error.kind, refused.error.retryable], ["upstream", false]);
  assert.doesNotMatch(!refused.ok ? refused.error.message : "", /cannot help/);
});

test("openai: completeJson refuses tools and a schema that is not an object, without calling the provider", async () => {
  const { llm, calls } = make([]);
  const a = await llm.completeJson({ ...base, prompt: "x", tools: [lookUp] }, Reply);
  const b = await llm.completeJson({ ...base, prompt: "x" }, z.array(z.string()));
  assert.deepEqual([!a.ok && a.error.kind, !b.ok && b.error.kind], ["validation", "validation"]);
  assert.equal(calls.length, 0);
});

test("openai: every row of the status table maps to its kind and retry flag", async () => {
  for (const row of STATUS_TABLE) {
    for (const status of row.statuses) {
      const { llm } = make([{ status, body: '{"error":{"message":"SECRET PROVIDER TEXT"}}' }]);
      const r = await llm.complete({ ...base, prompt: "Hi" });
      assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], [row.kind, row.retryable], `${row.name} ${status}`);
      assert.doesNotMatch(!r.ok ? r.error.message : "", /SECRET/);
    }
  }
  assert.deepEqual(kindForStatus(418), { kind: "unexpected", retryable: false });
});

test("openai: a network failure is retryable, and an unreadable or empty reply is upstream and not retryable", async () => {
  const net = make([new Error(`down ${KEY}`)]);
  const a = await net.llm.complete({ ...base, prompt: "Hi" });
  assert.deepEqual(!a.ok && [a.error.kind, a.error.retryable], ["network", true]);
  assert.doesNotMatch(!a.ok ? a.error.message : "", /sk-openai/);
  for (const body of ["not json", fixture("empty.json")]) {
    const r = await make([{ status: 200, body }]).llm.complete({ ...base, prompt: "Hi" });
    assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], ["upstream", false]);
  }
});

test("openai: a bad input is a validation error and nothing is sent", async () => {
  const { llm, calls } = make([]);
  const r = await llm.complete({ prompt: "", maxOutputTokens: 5 });
  assert.equal(!r.ok && r.error.kind, "validation");
  assert.equal(calls.length, 0);
});

test("openai: one log entry per call, with no prompt, reply, tool input or key", async () => {
  const logger = createMemoryLogger({ env: "prod", clock: createFixedClock() });
  const { llm } = make([{ status: 200, body: fixture("text.json") }], { logger });
  await llm.complete({ ...base, prompt: "PRIVATE PROMPT" });
  assert.equal(logger.entries.length, 1);
  assert.doesNotMatch(JSON.stringify(logger.entries[0]), /PRIVATE|Hello from|sk-openai/);
  assert.deepEqual(logger.entries[0]?.data, { adapter: "openai", model: "gpt-test-mini", inputTokens: 12, outputTokens: 7, ms: logger.entries[0]?.data?.ms, result: "ok" });
});
