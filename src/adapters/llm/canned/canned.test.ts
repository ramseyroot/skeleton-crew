import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { defineTool } from "../../../ports/llm.ts";
import { errorMap } from "./errors.ts";
import { CANNED_MODEL, createCannedLlm } from "./index.ts";

const base = { maxOutputTokens: 50 };
const Reply = z.object({ blocks: z.array(z.object({ kind: z.string(), text: z.string() })) });
const lookUp = defineTool({ name: "look_up", description: "Reads.", inputSchema: z.object({ q: z.string() }), readOnly: true });

test("canned: the first matching rule answers, the same way every time", async () => {
  const llm = createCannedLlm([{ match: "hello", text: "hi there" }, { match: /hel/, text: "other" }]);
  for (let i = 0; i < 2; i++) {
    const r = await llm.complete({ ...base, prompt: "say hello" });
    assert.equal(r.ok && r.value.text, "hi there");
    assert.equal(r.ok && r.value.model, CANNED_MODEL);
    assert.deepEqual(r.ok && r.value.toolCalls, []);
  }
  assert.equal(llm.name, "canned");
});

test("canned: no matching rule and bad input are validation errors", async () => {
  const llm = createCannedLlm([{ match: "x", text: "y" }]);
  const none = await llm.complete({ ...base, prompt: "nothing" });
  assert.equal(!none.ok && none.error.kind, "validation");
  const bad = await llm.complete({ prompt: "x", maxOutputTokens: 0 });
  assert.equal(!bad.ok && bad.error.kind, "validation");
});

test("canned: a rule can fail with a chosen kind and retry flag", async () => {
  const llm = createCannedLlm([{ match: "slow", fail: "rate_limited", retryable: true }, { match: "bad", fail: "unauthorized" }]);
  const a = await llm.complete({ ...base, prompt: "slow" });
  assert.deepEqual(!a.ok && [a.error.kind, a.error.retryable], ["rate_limited", true]);
  const b = await llm.completeJson({ ...base, prompt: "bad" }, Reply);
  assert.deepEqual(!b.ok && [b.error.kind, b.error.retryable], ["unauthorized", false]);
});

test("canned: completeJson returns a checked value, and a value that fails the schema is invalid_output", async () => {
  const llm = createCannedLlm([{ match: "good", json: { blocks: [{ kind: "text", text: "hi" }] } }, { match: "wrong", json: { nope: 1 } }, { match: "words", text: "not json" }]);
  const good = await llm.completeJson({ ...base, prompt: "good" }, Reply);
  assert.deepEqual(good.ok && good.value.value, { blocks: [{ kind: "text", text: "hi" }] });
  for (const prompt of ["wrong", "words"]) {
    const r = await llm.completeJson({ ...base, prompt }, Reply);
    assert.equal(!r.ok && r.error.kind, "upstream");
    assert.match(!r.ok ? r.error.message : "", /^invalid_output:/);
    assert.equal(!r.ok && r.error.retryable, false);
  }
});

test("canned: tool calls are returned as data, and a call for a tool that was not offered is dropped and counted", async () => {
  const llm = createCannedLlm([{ match: "find", toolCalls: [{ name: "look_up", input: { q: "a" } }, { name: "delete_all", input: {} }] }]);
  const r = await llm.complete({ ...base, prompt: "find it", tools: [lookUp] });
  assert.deepEqual(r.ok && r.value.toolCalls, [{ name: "look_up", input: { q: "a" } }]);
  assert.equal(r.ok && r.value.usage.droppedToolCalls, 1);
  assert.equal(r.ok && r.value.text, "");
});

test("canned: token counts are stable and the error map has no rules", async () => {
  const llm = createCannedLlm([{ match: "abc", text: "12345678" }]);
  const r = await llm.complete({ ...base, system: "sys", prompt: "abc" });
  assert.deepEqual(r.ok && r.value.usage, { inputTokens: 2, outputTokens: 2, droppedToolCalls: 0 });
  assert.equal(errorMap.rules.length, 0);
});

test("canned: completeJson does not take tools", async () => {
  const llm = createCannedLlm([{ match: "x", json: { blocks: [] } }]);
  const r = await llm.completeJson({ ...base, prompt: "x", tools: [lookUp] }, Reply);
  assert.equal(!r.ok && r.error.kind, "validation");
});
