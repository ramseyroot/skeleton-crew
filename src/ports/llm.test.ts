import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { err, makeError, ok } from "../lib/result.ts";
import {
  DEFAULT_LLM_TIMEOUT_MS,
  LlmImageInputSchema,
  LlmInputSchema,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_MESSAGES,
  MAX_TOOL_RESULT_BYTES,
  assistantMessage,
  defineTool,
  toolResult,
} from "./llm.ts";

const schema = z.object({ q: z.string() });
const png = (n = 8): Uint8Array => new Uint8Array(n).fill(1);
const base = { maxOutputTokens: 10 };

/** The fixed texts of the issues, or null when the input is valid. */
function problems(input: unknown): string[] | null {
  const r = LlmInputSchema.safeParse(input);
  return r.success ? null : r.error.issues.filter((i) => i.code === "custom").map((i) => i.message);
}

test("defineTool: a write tool always needs confirmation, a read-only tool does not unless asked", () => {
  assert.equal(defineTool({ name: "send_email", description: "Sends one email.", inputSchema: schema }).confirm, true);
  assert.equal(defineTool({ name: "look_up", description: "Reads.", inputSchema: schema, readOnly: true }).confirm, false);
  assert.equal(defineTool({ name: "look_up", description: "Reads.", inputSchema: schema, readOnly: true, confirm: true }).confirm, true);
});

test("defineTool refuses a write tool with confirm false, a bad name and an empty description", () => {
  assert.throws(() => defineTool({ name: "send_email", description: "x", inputSchema: schema, confirm: false }), /must keep confirm: true/);
  assert.throws(() => defineTool({ name: "bad name", description: "x", inputSchema: schema }), /letters, digits and underscores/);
  assert.throws(() => defineTool({ name: "ok", description: " ", inputSchema: schema }), /needs a description/);
});

test("the input schema defaults the timeout and rejects bad numbers and hand-made tools", () => {
  const good = LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 10 });
  assert.equal(good.success && good.data.timeoutMs, DEFAULT_LLM_TIMEOUT_MS);
  assert.equal(LlmInputSchema.safeParse({ prompt: "", maxOutputTokens: 10 }).success, false);
  assert.equal(LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 0 }).success, false);
  assert.equal(LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 1.5 }).success, false);
  assert.equal(LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 5, timeoutMs: -1 }).success, false);
  const fake = { name: "x", description: "d", inputSchema: schema, readOnly: false, confirm: false };
  assert.equal(LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 5, tools: [fake] }).success, false);
  const tool = defineTool({ name: "x", description: "d", inputSchema: schema });
  assert.equal(LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 5, tools: [tool] }).success, true);
});

test("exactly one of prompt, parts and messages is needed", () => {
  const parts = [{ kind: "text", text: "hi" }];
  const messages = [{ role: "user", parts }];
  assert.equal(problems({ ...base, prompt: "hi" }), null);
  assert.equal(problems({ ...base, parts }), null);
  assert.equal(problems({ ...base, messages }), null);
  for (const input of [{ ...base }, { ...base, prompt: "hi", parts }, { ...base, parts, messages }, { ...base, prompt: "hi", messages }]) {
    assert.deepEqual(problems(input), ["give exactly one of prompt, parts or messages"]);
  }
  assert.deepEqual(problems({ ...base, parts: [] }), ["parts must not be empty"]);
  assert.deepEqual(problems({ ...base, messages: [] }), ["messages must not be empty"]);
});

test("media parts: allowed types, sizes, count and total are checked, and the messages hold no values", () => {
  const img = { kind: "image", mimeType: "image/png", data: png() };
  assert.equal(problems({ ...base, parts: [{ kind: "text", text: "see" }, img, { kind: "file", mimeType: "application/pdf", data: png(), name: "SECRET-NAME.pdf" }] }), null);
  const bad = (part: unknown) => problems({ ...base, parts: [part] });
  assert.deepEqual(bad({ ...img, mimeType: "image/bmp" }), ["image type is not allowed"]);
  assert.deepEqual(bad({ kind: "file", mimeType: "text/plain", data: png() }), ["file type is not allowed"]);
  assert.deepEqual(bad({ ...img, data: new Uint8Array(0) }), ["a media part has no bytes"]);
  assert.deepEqual(bad({ ...img, data: new Uint8Array(MAX_IMAGE_BYTES + 1) }), ["image is over 5 MB"]);
  assert.deepEqual(bad({ kind: "file", mimeType: "application/pdf", data: new Uint8Array(MAX_FILE_BYTES + 1) }), ["PDF is over 10 MB"]);
  assert.deepEqual(problems({ ...base, parts: Array.from({ length: 6 }, () => img) }), ["more than 5 media parts"]);
  const pdf = { kind: "file", mimeType: "application/pdf", data: new Uint8Array(9 * 1024 * 1024) };
  assert.deepEqual(problems({ ...base, parts: [pdf, pdf, pdf] }), ["media is over 20 MB in total"]);
});

test("media limits count across all messages", () => {
  const img = { kind: "image", mimeType: "image/png", data: png() };
  const turn = [{ role: "user", parts: [img, img, img] }, { role: "assistant", parts: [{ kind: "text", text: "ok" }] }, { role: "user", parts: [img, img, img] }];
  assert.deepEqual(problems({ ...base, messages: turn }), ["more than 5 media parts"]);
});

test("messages: order rules", () => {
  const user = { role: "user", parts: [{ kind: "text", text: "hi" }] };
  const asst = { role: "assistant", parts: [{ kind: "text", text: "yo" }] };
  assert.equal(problems({ ...base, messages: [user, asst, user] }), null);
  assert.deepEqual(problems({ ...base, messages: [asst, user] }), ["the first message must be from the user"]);
  assert.deepEqual(problems({ ...base, messages: [user, asst] }), ["the last message must be from the user or a tool"]);
  assert.deepEqual(problems({ ...base, messages: [user, { role: "assistant", parts: [] }, user] }), ["an assistant message is empty"]);
  assert.deepEqual(problems({ ...base, messages: Array.from({ length: MAX_MESSAGES + 1 }, (_, i) => (i % 2 === 0 ? user : asst)) }), [`more than ${MAX_MESSAGES} messages`]);
});

test("messages: tool calls and results must pair up, one result for each call", () => {
  const user = { role: "user", parts: [{ kind: "text", text: "find" }] };
  const calls = [{ id: "c1", name: "look_up", input: { q: "a" } }, { id: "c2", name: "look_up", input: { q: "b" } }];
  const asst = { role: "assistant", parts: [], toolCalls: calls };
  const tool = (ids: string[]) => ({ role: "tool", results: ids.map((callId) => ({ callId, name: "look_up", result: { n: 1 } })) });
  assert.equal(problems({ ...base, messages: [user, asst, tool(["c1", "c2"])] }), null);
  assert.deepEqual(problems({ ...base, messages: [user, asst, tool(["c1"])] }), ["a tool message needs exactly one result for each tool call"]);
  assert.deepEqual(problems({ ...base, messages: [user, asst, tool(["c1", "c1"])] }), ["a tool message needs exactly one result for each tool call"]);
  assert.deepEqual(problems({ ...base, messages: [user, asst, tool(["c1", "zz"])] }), ["a tool message needs exactly one result for each tool call"]);
  assert.deepEqual(problems({ ...base, messages: [user, tool(["c1"])] }), ["a tool message must follow an assistant message with tool calls"]);
  assert.deepEqual(problems({ ...base, messages: [user, asst] }), ["the last message must be from the user or a tool", "tool calls must be followed by a tool message"]);
  assert.deepEqual(problems({ ...base, messages: [user, { ...asst, toolCalls: [calls[0], calls[0]] }, tool(["c1"])] }), ["tool call ids must be unique"]);
});

test("messages: a tool result must be JSON data and at most 50 KB", () => {
  const user = { role: "user", parts: [{ kind: "text", text: "find" }] };
  const asst = { role: "assistant", parts: [], toolCalls: [{ id: "c1", name: "t", input: {} }] };
  const withResult = (result: unknown) => ({ ...base, messages: [user, asst, { role: "tool", results: [{ callId: "c1", name: "t", result }] }] });
  assert.equal(problems(withResult({ ok: true })), null);
  assert.deepEqual(problems(withResult("x".repeat(MAX_TOOL_RESULT_BYTES))), ["a tool result is over 50 KB"]);
  assert.deepEqual(problems(withResult(undefined)), ["a tool result is not JSON data"]);
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.deepEqual(problems(withResult(loop)), ["a tool result is not JSON data"]);
  assert.deepEqual(problems(withResult(10n)), ["a tool result is not JSON data"]);
});

test("a structural error gives no custom message, so no value can leak", () => {
  assert.deepEqual(problems({ ...base, parts: [{ kind: "image", mimeType: "image/png", data: "SECRET-BYTES" }] }), []);
  assert.equal(LlmInputSchema.safeParse({ ...base, parts: [{ kind: "image", mimeType: "image/png", data: "SECRET-BYTES" }] }).success, false);
});

test("the image input defaults and its limits", () => {
  const d = LlmImageInputSchema.safeParse({ prompt: "a cat" });
  assert.deepEqual(d.success && [d.data.count, d.data.size, d.data.timeoutMs], [1, "square", 60000]);
  for (const bad of [{ prompt: "" }, { prompt: "x", count: 0 }, { prompt: "x", count: 5 }, { prompt: "x", count: 1.5 }, { prompt: "x", size: "huge" }]) {
    assert.equal(LlmImageInputSchema.safeParse(bad).success, false);
  }
  assert.equal(LlmImageInputSchema.safeParse({ prompt: "x", count: 4, size: "landscape" }).success, true);
});

test("assistantMessage builds the message to store for a reply", () => {
  const usage = { inputTokens: 1, outputTokens: 1, droppedToolCalls: 0 };
  assert.deepEqual(assistantMessage({ text: "hello", toolCalls: [] }), { role: "assistant", parts: [{ kind: "text", text: "hello" }] });
  const calls = [{ id: "c1", name: "look_up", input: { q: "a" } }];
  assert.deepEqual(assistantMessage({ text: "", toolCalls: calls }), { role: "assistant", parts: [], toolCalls: calls });
  assert.equal(usage.droppedToolCalls, 0);
});

test("toolResult keeps a value, and hides the error of a failure", () => {
  const call = { id: "c1", name: "look_up" };
  assert.deepEqual(toolResult(call, ok({ n: 2 })), { callId: "c1", name: "look_up", result: { n: 2 } });
  const failed = toolResult(call, err(makeError("upstream", "db.x.y", "s", "SECRET internal text")));
  assert.deepEqual(failed, { callId: "c1", name: "look_up", result: "The action failed.", isError: true });
});
