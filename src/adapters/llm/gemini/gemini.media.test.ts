// Saved request checks for images, PDF files, chat turns, tool results and image output (llm-media requirement 7.2).
// The shapes come from Google's public Gemini API documentation. No test calls a live API.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { MAX_IMAGE_OUT_BYTES, defineTool } from "../../../ports/llm.ts";
import { createFixedClock } from "../../clock/fixed/index.ts";
import { createMemoryLogger } from "../../logger/memory/index.ts";
import { createGeminiLlm } from "./index.ts";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trim();
const base = { maxOutputTokens: 100 };
const png = new Uint8Array([1, 2, 3]);
const lookUp = defineTool({ name: "look_up", description: "Reads.", inputSchema: z.object({ q: z.string() }), readOnly: true });

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function make(answers: Array<{ status: number; body: string }>, extra: { imageModel?: string; logger?: ReturnType<typeof createMemoryLogger> } = {}) {
  const sent: Sent[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    const a = answers.shift() ?? { status: 500, body: "{}" };
    return new Response(a.body, { status: a.status });
  }) as unknown as typeof fetch;
  const made = createGeminiLlm({ apiKey: "AIza-x", model: "gemini-test-flash", fetch: f, ...extra });
  assert.ok(made.ok);
  return { llm: made.ok ? made.value : (undefined as never), sent };
}

const text = () => ({ status: 200, body: fixture("text.json") });

test("gemini media: a prompt call sends exactly the body it sent before this spec", async () => {
  const { llm, sent } = make([text()]);
  await llm.complete({ ...base, system: "Be brief.", prompt: "Hi" });
  assert.deepEqual(sent[0]?.body, { contents: [{ role: "user", parts: [{ text: "Hi" }] }], generationConfig: { maxOutputTokens: 100 }, systemInstruction: { parts: [{ text: "Be brief." }] } });
});

test("gemini media: an image and a PDF go as inlineData in order, and the file name is never sent", async () => {
  const { llm, sent } = make([text()]);
  await llm.complete({
    ...base,
    parts: [
      { kind: "text", text: "Read these" },
      { kind: "image", mimeType: "image/png", data: png },
      { kind: "file", mimeType: "application/pdf", data: png, name: "SECRET-NAME.pdf" },
    ],
  });
  assert.deepEqual((sent[0]?.body.contents as unknown[])[0], {
    role: "user",
    parts: [{ text: "Read these" }, { inlineData: { mimeType: "image/png", data: "AQID" } }, { inlineData: { mimeType: "application/pdf", data: "AQID" } }],
  });
  assert.doesNotMatch(JSON.stringify(sent[0]?.body), /SECRET-NAME|AIza/);
  assert.equal(sent[0]?.url.includes("AIza"), false);
});

test("gemini media: a chat sends the model turn with its call and a functionResponse matched by name", async () => {
  const { llm, sent } = make([text()]);
  await llm.complete({
    ...base,
    tools: [lookUp],
    messages: [
      { role: "user", parts: [{ kind: "text", text: "find rice" }] },
      { role: "assistant", parts: [{ kind: "text", text: "Looking." }], toolCalls: [{ id: "call_1", name: "look_up", input: { q: "rice" } }] },
      { role: "tool", results: [{ callId: "call_1", name: "look_up", result: { found: 3 } }] },
    ],
  });
  assert.deepEqual(sent[0]?.body.contents, [
    { role: "user", parts: [{ text: "find rice" }] },
    { role: "model", parts: [{ text: "Looking." }, { functionCall: { name: "look_up", args: { q: "rice" } } }] },
    { role: "user", parts: [{ functionResponse: { name: "look_up", response: { result: { found: 3 } } } }] },
  ]);
});

test("gemini media: a failed tool result is sent as an error object", async () => {
  const { llm, sent } = make([text()]);
  await llm.complete({
    ...base,
    messages: [
      { role: "user", parts: [{ kind: "text", text: "go" }] },
      { role: "assistant", parts: [], toolCalls: [{ id: "call_1", name: "look_up", input: {} }] },
      { role: "tool", results: [{ callId: "call_1", name: "look_up", result: "The action failed.", isError: true }] },
    ],
  });
  const last = (sent[0]?.body.contents as Array<{ parts: unknown[] }>)[2];
  assert.deepEqual(last?.parts, [{ functionResponse: { name: "look_up", response: { error: "The action failed." } } }]);
});

test("gemini media: completeJson works with parts and keeps the JSON mode request", async () => {
  const { llm, sent } = make([{ status: 200, body: fixture("json-reply.json") }]);
  const Reply = z.object({ blocks: z.array(z.object({ kind: z.string(), text: z.string() })) });
  const r = await llm.completeJson({ ...base, parts: [{ kind: "image", mimeType: "image/png", data: png }] }, Reply);
  assert.equal(r.ok, true);
  assert.equal((sent[0]?.body.generationConfig as { responseMimeType: string }).responseMimeType, "application/json");
});

test("gemini media: limits and bad types are refused before any call, with no value in the message", async () => {
  const { llm, sent } = make([text()]);
  const img = { kind: "image", mimeType: "image/png", data: png } as const;
  const tooMany = await llm.complete({ ...base, parts: [img, img, img, img, img, img] });
  assert.equal(!tooMany.ok && tooMany.error.message, "the input is not valid: more than 5 media parts");
  const wrong = await llm.complete({ ...base, parts: [{ ...img, mimeType: "image/bmp" } as never] });
  assert.equal(!wrong.ok && wrong.error.message, "the input is not valid: image type is not allowed");
  assert.equal(sent.length, 0);
});

test("gemini media: generateImage asks for an image of the right shape and reads the inline data", async () => {
  const { llm, sent } = make([{ status: 200, body: fixture("image.json") }], { imageModel: "gemini-test-image" });
  assert.deepEqual(llm.produces, ["text", "image"]);
  const r = await llm.generateImage({ prompt: "a cat", size: "portrait" });
  assert.equal(sent[0]?.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-test-image:generateContent");
  assert.equal(sent[0]?.headers["x-goog-api-key"], "AIza-x");
  assert.deepEqual(sent[0]?.body, { contents: [{ role: "user", parts: [{ text: "a cat" }] }], generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "2:3" } } });
  assert.deepEqual(r.ok && r.value.images.map((i) => [i.mimeType, Array.from(i.data)]), [["image/png", [1, 2, 3]]]);
  assert.deepEqual(r.ok && [r.value.model, r.value.usage], ["gemini-test-image", { inputTokens: 8, outputTokens: 1290, droppedToolCalls: 0 }]);
});

test("gemini media: more than one image per call is refused before any call, and sizes map to aspect ratios", async () => {
  const { llm, sent } = make([{ status: 200, body: fixture("image.json") }, { status: 200, body: fixture("image.json") }], { imageModel: "gemini-test-image" });
  const many = await llm.generateImage({ prompt: "a cat", count: 2 });
  assert.equal(!many.ok && many.error.message, "this adapter makes one image per call");
  assert.equal(sent.length, 0);
  await llm.generateImage({ prompt: "a cat", size: "landscape" });
  await llm.generateImage({ prompt: "a cat" });
  const ratios = sent.map((s) => (s.body.generationConfig as { imageConfig: { aspectRatio: string } }).imageConfig.aspectRatio);
  assert.deepEqual(ratios, ["3:2", "1:1"]);
});

test("gemini media: without an image model, generateImage is forbidden and nothing is sent", async () => {
  const { llm, sent } = make([]);
  assert.deepEqual(llm.produces, ["text"]);
  const r = await llm.generateImage({ prompt: "a cat" });
  assert.equal(!r.ok && r.error.kind, "forbidden");
  assert.equal(sent.length, 0);
});

test("gemini media: a reply with no image, a wrong image type or an oversized image is an upstream error that is not retryable", async () => {
  const big = JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: Buffer.alloc(MAX_IMAGE_OUT_BYTES + 1, 1).toString("base64") } }] } }] });
  for (const body of [fixture("text.json"), fixture("image-bad-type.json"), "{}", big]) {
    const r = await make([{ status: 200, body }], { imageModel: "gemini-test-image" }).llm.generateImage({ prompt: "a cat" });
    assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], ["upstream", false]);
  }
});

test("gemini media: image errors use the same status table", async () => {
  for (const [status, kind, retryable] of [[403, "unauthorized", false], [429, "rate_limited", true], [503, "upstream", true], [400, "validation", false]] as const) {
    const r = await make([{ status, body: '{"error":"SECRET PROVIDER TEXT"}' }], { imageModel: "gemini-test-image" }).llm.generateImage({ prompt: "a cat" });
    assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], [kind, retryable]);
    assert.doesNotMatch(!r.ok ? r.error.message : "", /SECRET/);
  }
});

test("gemini media: the log entry adds media or image counts only when there are some, and never the content", async () => {
  const logger = createMemoryLogger({ env: "prod", clock: createFixedClock() });
  const { llm } = make([text(), text(), { status: 200, body: fixture("image.json") }], { imageModel: "gemini-test-image", logger });
  await llm.complete({ ...base, parts: [{ kind: "text", text: "PRIVATE" }, { kind: "image", mimeType: "image/png", data: png }] });
  await llm.complete({ ...base, prompt: "PRIVATE" });
  await llm.generateImage({ prompt: "PRIVATE" });
  assert.deepEqual([logger.entries[0]?.data?.parts, logger.entries[0]?.data?.mediaBytes], [1, 3]);
  assert.equal("parts" in (logger.entries[1]?.data ?? {}), false);
  assert.deepEqual([logger.entries[2]?.data?.images, logger.entries[2]?.data?.imageBytes], [1, 3]);
  assert.doesNotMatch(JSON.stringify(logger.entries), /PRIVATE|AQID|AIza/);
});
