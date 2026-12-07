// Saved request checks for images, PDF files, chat turns, tool results and image output (llm-media requirement 7.2).
// The shapes come from OpenAI's public API documentation. No test calls a live API.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { MAX_IMAGE_OUT_BYTES, defineTool } from "../../../ports/llm.ts";
import { createFixedClock } from "../../clock/fixed/index.ts";
import { createMemoryLogger } from "../../logger/memory/index.ts";
import { createOpenAiLlm } from "./index.ts";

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
  const made = createOpenAiLlm({ apiKey: "sk-openai-x", model: "gpt-test-mini", fetch: f, ...extra });
  assert.ok(made.ok);
  return { llm: made.ok ? made.value : (undefined as never), sent };
}

const text = () => ({ status: 200, body: fixture("text.json") });

test("openai media: a prompt call sends exactly the body it sent before this spec", async () => {
  const { llm, sent } = make([text()]);
  await llm.complete({ ...base, system: "Be brief.", prompt: "Hi" });
  assert.deepEqual(sent[0]?.body, { model: "gpt-test-mini", messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "Hi" }], max_completion_tokens: 100 });
});

test("openai media: an image and a PDF go as a data URI and a file part in order, and the file name is never sent", async () => {
  const { llm, sent } = make([text()]);
  await llm.complete({
    ...base,
    parts: [
      { kind: "text", text: "Read these" },
      { kind: "image", mimeType: "image/png", data: png },
      { kind: "file", mimeType: "application/pdf", data: png, name: "SECRET-NAME.pdf" },
    ],
  });
  assert.deepEqual((sent[0]?.body.messages as unknown[])[0], {
    role: "user",
    content: [
      { type: "text", text: "Read these" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } },
      { type: "file", file: { filename: "document.pdf", file_data: "data:application/pdf;base64,AQID" } },
    ],
  });
  assert.doesNotMatch(JSON.stringify(sent[0]?.body), /SECRET-NAME/);
});

test("openai media: a chat sends the assistant tool calls and one tool message for each result", async () => {
  const { llm, sent } = make([text()]);
  await llm.complete({
    ...base,
    tools: [lookUp],
    messages: [
      { role: "user", parts: [{ kind: "text", text: "find rice" }] },
      { role: "assistant", parts: [], toolCalls: [{ id: "call_01", name: "look_up", input: { q: "rice" } }, { id: "call_02", name: "look_up", input: { q: "beans" } }] },
      { role: "tool", results: [{ callId: "call_01", name: "look_up", result: { found: 3 } }, { callId: "call_02", name: "look_up", result: "The action failed.", isError: true }] },
    ],
  });
  assert.deepEqual(sent[0]?.body.messages, [
    { role: "user", content: "find rice" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "call_01", type: "function", function: { name: "look_up", arguments: '{"q":"rice"}' } },
        { id: "call_02", type: "function", function: { name: "look_up", arguments: '{"q":"beans"}' } },
      ],
    },
    { role: "tool", tool_call_id: "call_01", content: '{"found":3}' },
    { role: "tool", tool_call_id: "call_02", content: '"The action failed."' },
  ]);
});

test("openai media: completeJson works with parts and keeps the JSON schema request", async () => {
  const { llm, sent } = make([{ status: 200, body: fixture("json-reply.json") }]);
  const Reply = z.object({ blocks: z.array(z.object({ kind: z.string(), text: z.string() })) });
  const r = await llm.completeJson({ ...base, parts: [{ kind: "image", mimeType: "image/png", data: png }] }, Reply);
  assert.equal(r.ok, true);
  assert.equal((sent[0]?.body.response_format as { type: string }).type, "json_schema");
});

test("openai media: limits and bad types are refused before any call, with no value in the message", async () => {
  const { llm, sent } = make([text()]);
  const img = { kind: "image", mimeType: "image/png", data: png } as const;
  const tooMany = await llm.complete({ ...base, parts: [img, img, img, img, img, img] });
  assert.equal(!tooMany.ok && tooMany.error.message, "the input is not valid: more than 5 media parts");
  const wrong = await llm.complete({ ...base, parts: [{ kind: "file", mimeType: "text/plain", data: png, name: "SECRET" } as never] });
  assert.equal(!wrong.ok && wrong.error.message, "the input is not valid: file type is not allowed");
  assert.equal(sent.length, 0);
});

test("openai media: generateImage sends the model, count and size, and reads base64 images", async () => {
  const { llm, sent } = make([{ status: 200, body: fixture("image.json") }], { imageModel: "gpt-image-test" });
  assert.deepEqual(llm.produces, ["text", "image"]);
  const r = await llm.generateImage({ prompt: "a cat", count: 2, size: "landscape" });
  assert.equal(sent[0]?.url, "https://api.openai.com/v1/images/generations");
  assert.equal(sent[0]?.headers.authorization, "Bearer sk-openai-x");
  assert.deepEqual(sent[0]?.body, { model: "gpt-image-test", prompt: "a cat", n: 2, size: "1536x1024" });
  assert.deepEqual(r.ok && r.value.images.map((i) => [i.mimeType, Array.from(i.data)]), [["image/png", [1, 2, 3]], ["image/png", [4, 5, 6]]]);
  assert.deepEqual(r.ok && [r.value.model, r.value.usage], ["gpt-image-test", { inputTokens: 12, outputTokens: 1056, droppedToolCalls: 0 }]);
});

test("openai media: generateImage uses the defaults, and refuses a bad count or size before any call", async () => {
  const { llm, sent } = make([{ status: 200, body: fixture("image.json") }], { imageModel: "gpt-image-test" });
  await llm.generateImage({ prompt: "a cat" });
  assert.deepEqual(sent[0]?.body, { model: "gpt-image-test", prompt: "a cat", n: 1, size: "1024x1024" });
  const bad = await llm.generateImage({ prompt: "a cat", count: 5 });
  assert.equal(!bad.ok && bad.error.message, "the input is not valid: count must be 1 to 4");
  assert.equal(sent.length, 1);
});

test("openai media: without an image model, generateImage is forbidden and nothing is sent", async () => {
  const { llm, sent } = make([]);
  assert.deepEqual(llm.produces, ["text"]);
  const r = await llm.generateImage({ prompt: "a cat" });
  assert.equal(!r.ok && r.error.kind, "forbidden");
  assert.equal(sent.length, 0);
});

test("openai media: an image reply with no base64 data, an empty reply, or an oversized image is an upstream error that is not retryable", async () => {
  const big = JSON.stringify({ data: [{ b64_json: Buffer.alloc(MAX_IMAGE_OUT_BYTES + 1, 1).toString("base64") }] });
  for (const body of [fixture("image-url-only.json"), "{}", big]) {
    const r = await make([{ status: 200, body }], { imageModel: "gpt-image-test" }).llm.generateImage({ prompt: "a cat" });
    assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], ["upstream", false]);
    assert.doesNotMatch(!r.ok ? r.error.message : "", /example\.invalid/);
  }
});

test("openai media: image errors use the same status table", async () => {
  for (const [status, kind, retryable] of [[401, "unauthorized", false], [429, "rate_limited", true], [503, "upstream", true], [400, "validation", false]] as const) {
    const r = await make([{ status, body: '{"error":"SECRET PROVIDER TEXT"}' }], { imageModel: "gpt-image-test" }).llm.generateImage({ prompt: "a cat" });
    assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], [kind, retryable]);
    assert.doesNotMatch(!r.ok ? r.error.message : "", /SECRET/);
  }
});

test("openai media: the log entry adds media or image counts only when there are some, and never the content", async () => {
  const logger = createMemoryLogger({ env: "prod", clock: createFixedClock() });
  const { llm } = make([text(), text(), { status: 200, body: fixture("image.json") }], { imageModel: "gpt-image-test", logger });
  await llm.complete({ ...base, parts: [{ kind: "text", text: "PRIVATE" }, { kind: "image", mimeType: "image/png", data: png }] });
  await llm.complete({ ...base, prompt: "PRIVATE" });
  await llm.generateImage({ prompt: "PRIVATE" });
  assert.deepEqual([logger.entries[0]?.data?.parts, logger.entries[0]?.data?.mediaBytes], [1, 3]);
  assert.equal("parts" in (logger.entries[1]?.data ?? {}), false);
  assert.deepEqual([logger.entries[2]?.data?.images, logger.entries[2]?.data?.imageBytes], [2, 6]);
  assert.doesNotMatch(JSON.stringify(logger.entries), /PRIVATE|AQID|BAUG/);
});
