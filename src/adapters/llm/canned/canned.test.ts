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
  assert.deepEqual(r.ok && r.value.toolCalls, [{ id: "call_1", name: "look_up", input: { q: "a" } }]);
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

// ---- llm-media ----

const bytes = new Uint8Array(8192).fill(7);
const image = { kind: "image", mimeType: "image/png", data: bytes } as const;
const pdf = { kind: "file", mimeType: "application/pdf", data: new Uint8Array(4096), name: "SECRET.pdf" } as const;

test("canned: rules match text in the parts and in messages", async () => {
  const llm = createCannedLlm([{ match: "receipt", text: "a receipt" }, { match: "invoice", text: "an invoice" }]);
  const a = await llm.complete({ ...base, parts: [{ kind: "text", text: "read this invoice" }, image] });
  assert.equal(a.ok && a.value.text, "an invoice");
  const b = await llm.complete({ ...base, messages: [{ role: "user", parts: [{ kind: "text", text: "my receipt" }] }, { role: "assistant", parts: [{ kind: "text", text: "ok" }] }, { role: "user", parts: [{ kind: "text", text: "and?" }] }] });
  assert.equal(b.ok && b.value.text, "a receipt");
});

test("canned: a rule can match on an image or a file, with or without text", async () => {
  const llm = createCannedLlm([{ has: "image", text: "saw an image" }, { has: "file", text: "saw a file" }, { match: /./, text: "text only" }]);
  const parts = (...p: unknown[]) => ({ ...base, parts: [{ kind: "text", text: "hi" }, ...p] }) as never;
  assert.equal((await llm.complete(parts(image))).ok && true, true);
  assert.equal((await llm.complete(parts(image)) as { value: { text: string } }).value.text, "saw an image");
  assert.equal((await llm.complete(parts(pdf)) as { value: { text: string } }).value.text, "saw a file");
  assert.equal((await llm.complete({ ...base, prompt: "hi" }) as { value: { text: string } }).value.text, "text only");
});

test("canned: media adds one input token for each 4096 bytes", async () => {
  const llm = createCannedLlm([{ match: "abcd", text: "" }]);
  const plain = await llm.complete({ ...base, prompt: "abcd" });
  const withMedia = await llm.complete({ ...base, parts: [{ kind: "text", text: "abcd" }, image, pdf] });
  assert.equal(plain.ok && plain.value.usage.inputTokens, 1);
  assert.equal(withMedia.ok && withMedia.value.usage.inputTokens, 1 + 2 + 1);
});

test("canned: bad media is refused with the rule broken, and the message holds no value", async () => {
  const llm = createCannedLlm([{ match: /./, text: "x" }]);
  const r = await llm.complete({ ...base, parts: [{ kind: "text", text: "hi" }, { ...pdf, mimeType: "text/plain" } as never] });
  assert.equal(!r.ok && r.error.kind, "validation");
  assert.equal(!r.ok && r.error.message, "the input is not valid: file type is not allowed");
  assert.doesNotMatch(!r.ok ? r.error.message : "", /SECRET/);
});

test("canned: accepts can be limited, and a part kind it does not accept is a validation error", async () => {
  const llm = createCannedLlm([{ match: /./, text: "x" }], { accepts: ["text"] });
  assert.deepEqual(llm.accepts, ["text"]);
  const r = await llm.complete({ ...base, parts: [{ kind: "text", text: "hi" }, image] });
  assert.equal(!r.ok && r.error.message, "this adapter does not accept image parts");
});

test("canned: tool calls keep their ids, a chat with a tool result is accepted, and ids are made when missing", async () => {
  const llm = createCannedLlm([{ match: "find", toolCalls: [{ id: "c9", name: "look_up", input: { q: "a" } }] }, { match: "found", text: "done" }]);
  const first = await llm.complete({ ...base, prompt: "find rice", tools: [lookUp] });
  assert.deepEqual(first.ok && first.value.toolCalls, [{ id: "c9", name: "look_up", input: { q: "a" } }]);
  const chat = await llm.complete({
    ...base,
    messages: [
      { role: "user", parts: [{ kind: "text", text: "find rice" }] },
      { role: "assistant", parts: [], toolCalls: [{ id: "c9", name: "look_up", input: { q: "a" } }] },
      { role: "tool", results: [{ callId: "c9", name: "look_up", result: { found: true } }] },
    ],
    tools: [lookUp],
  });
  assert.equal(chat.ok, true);
  const ok2 = await llm.complete({ ...base, messages: [{ role: "user", parts: [{ kind: "text", text: "found" }] }] });
  assert.equal(ok2.ok && ok2.value.text, "done");
});

test("canned: generateImage returns a 1x1 PNG by default, a rule's images, and refuses bad input", async () => {
  const llm = createCannedLlm([{ match: "logo", images: [{ mimeType: "image/png", data: new Uint8Array([9, 9]) }] }, { match: "broken", fail: "upstream", retryable: true }]);
  const d = await llm.generateImage({ prompt: "a cat", count: 2 });
  assert.equal(d.ok && d.value.images.length, 2);
  assert.deepEqual(d.ok && Array.from(d.value.images[0]?.data.subarray(0, 4) ?? []), [0x89, 0x50, 0x4e, 0x47]);
  const r = await llm.generateImage({ prompt: "a logo" });
  assert.deepEqual(r.ok && Array.from(r.value.images[0]?.data ?? []), [9, 9]);
  const f = await llm.generateImage({ prompt: "broken thing" });
  assert.deepEqual(!f.ok && [f.error.kind, f.error.retryable], ["upstream", true]);
  const bad = await llm.generateImage({ prompt: "x", count: 9 });
  assert.equal(!bad.ok && bad.error.message, "the input is not valid: count must be 1 to 4");
});

test("canned: an adapter that makes no images returns forbidden from generateImage", async () => {
  const llm = createCannedLlm([], { produces: ["text"] });
  const r = await llm.generateImage({ prompt: "a cat" });
  assert.equal(!r.ok && r.error.kind, "forbidden");
  assert.deepEqual(llm.produces, ["text"]);
});
