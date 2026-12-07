// Saved request checks for images, PDF files, chat turns and tool results (llm-media requirement 7.2).
// The shapes come from Anthropic's public Messages API documentation. No test calls a live API.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { defineTool } from "../../../ports/llm.ts";
import { createFixedClock } from "../../clock/fixed/index.ts";
import { createMemoryLogger } from "../../logger/memory/index.ts";
import { createAnthropicLlm } from "./index.ts";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trim();
const base = { maxOutputTokens: 100 };
const png = new Uint8Array([1, 2, 3]);
const lookUp = defineTool({ name: "look_up", description: "Reads.", inputSchema: z.object({ q: z.string() }), readOnly: true });

function make(answer: string, logger?: ReturnType<typeof createMemoryLogger>) {
  const bodies: Array<Record<string, unknown>> = [];
  const f = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(answer, { status: 200 });
  }) as unknown as typeof fetch;
  const made = createAnthropicLlm({ apiKey: "sk-ant-x", model: "claude-haiku-test", fetch: f, ...(logger ? { logger } : {}) });
  assert.ok(made.ok);
  return { llm: made.ok ? made.value : (undefined as never), bodies };
}

test("anthropic media: a prompt call sends exactly the body it sent before this spec", async () => {
  const { llm, bodies } = make(fixture("text.json"));
  await llm.complete({ ...base, system: "Be brief.", prompt: "Hi" });
  assert.deepEqual(bodies[0], { model: "claude-haiku-test", max_tokens: 100, messages: [{ role: "user", content: "Hi" }], system: "Be brief." });
});

test("anthropic media: an image and a PDF go as base64 blocks in order, and the file name is never sent", async () => {
  const { llm, bodies } = make(fixture("text.json"));
  const r = await llm.complete({
    ...base,
    parts: [
      { kind: "text", text: "Read these" },
      { kind: "image", mimeType: "image/png", data: png },
      { kind: "file", mimeType: "application/pdf", data: png, name: "SECRET-NAME.pdf" },
    ],
  });
  assert.equal(r.ok, true);
  assert.deepEqual((bodies[0]?.messages as unknown[])[0], {
    role: "user",
    content: [
      { type: "text", text: "Read these" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: "AQID" } },
    ],
  });
  assert.doesNotMatch(JSON.stringify(bodies[0]), /SECRET-NAME/);
});

test("anthropic media: a chat sends the assistant tool call and the tool result", async () => {
  const { llm, bodies } = make(fixture("text.json"));
  const r = await llm.complete({
    ...base,
    tools: [lookUp],
    messages: [
      { role: "user", parts: [{ kind: "text", text: "find rice" }] },
      { role: "assistant", parts: [{ kind: "text", text: "Looking." }], toolCalls: [{ id: "toolu_01", name: "look_up", input: { q: "rice" } }] },
      { role: "tool", results: [{ callId: "toolu_01", name: "look_up", result: { found: 3 } }] },
    ],
  });
  assert.equal(r.ok && r.value.text, "Hello from the model.");
  assert.deepEqual(bodies[0]?.messages, [
    { role: "user", content: "find rice" },
    { role: "assistant", content: [{ type: "text", text: "Looking." }, { type: "tool_use", id: "toolu_01", name: "look_up", input: { q: "rice" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_01", content: '{"found":3}' }] },
  ]);
});

test("anthropic media: a failed tool result is marked is_error", async () => {
  const { llm, bodies } = make(fixture("text.json"));
  await llm.complete({
    ...base,
    messages: [
      { role: "user", parts: [{ kind: "text", text: "go" }] },
      { role: "assistant", parts: [], toolCalls: [{ id: "t1", name: "look_up", input: {} }] },
      { role: "tool", results: [{ callId: "t1", name: "look_up", result: "The action failed.", isError: true }] },
    ],
  });
  const last = (bodies[0]?.messages as Array<{ content: Array<Record<string, unknown>> }>)[2];
  assert.deepEqual(last?.content[0], { type: "tool_result", tool_use_id: "t1", content: '"The action failed."', is_error: true });
});

test("anthropic media: completeJson works with parts, and the reply tool is still forced", async () => {
  const { llm, bodies } = make(fixture("json-reply.json"));
  const Reply = z.object({ blocks: z.array(z.object({ kind: z.string(), text: z.string() })) });
  const r = await llm.completeJson({ ...base, parts: [{ kind: "image", mimeType: "image/png", data: png }] }, Reply);
  assert.equal(r.ok, true);
  assert.deepEqual(bodies[0]?.tool_choice, { type: "tool", name: "reply" });
});

test("anthropic media: limits and bad types are refused before any call, with no value in the message", async () => {
  const { llm, bodies } = make(fixture("text.json"));
  const img = { kind: "image", mimeType: "image/png", data: png } as const;
  const tooMany = await llm.complete({ ...base, parts: [img, img, img, img, img, img] });
  assert.equal(!tooMany.ok && tooMany.error.message, "the input is not valid: more than 5 media parts");
  const wrong = await llm.complete({ ...base, parts: [{ ...img, mimeType: "image/bmp" } as never] });
  assert.equal(!wrong.ok && wrong.error.message, "the input is not valid: image type is not allowed");
  const both = await llm.complete({ ...base, prompt: "x", parts: [img] });
  assert.equal(!both.ok && both.error.message, "the input is not valid: give exactly one of prompt, parts or messages");
  assert.equal(bodies.length, 0);
});

test("anthropic media: it accepts text, images and files, and makes no images", async () => {
  const { llm, bodies } = make(fixture("text.json"));
  assert.deepEqual([llm.accepts, llm.produces], [["text", "image", "file"], ["text"]]);
  const r = await llm.generateImage({ prompt: "a cat" });
  assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], ["forbidden", false]);
  assert.equal(bodies.length, 0);
});

test("anthropic media: the log entry adds the media count and bytes only for a call with media, and never the content", async () => {
  const logger = createMemoryLogger({ env: "prod", clock: createFixedClock() });
  const { llm } = make(fixture("text.json"), logger);
  await llm.complete({ ...base, parts: [{ kind: "text", text: "PRIVATE" }, { kind: "image", mimeType: "image/png", data: png }] });
  await llm.complete({ ...base, prompt: "PRIVATE" });
  assert.equal(logger.entries[0]?.data?.parts, 1);
  assert.equal(logger.entries[0]?.data?.mediaBytes, 3);
  assert.equal("parts" in (logger.entries[1]?.data ?? {}), false);
  assert.doesNotMatch(JSON.stringify(logger.entries), /PRIVATE|AQID/);
});
