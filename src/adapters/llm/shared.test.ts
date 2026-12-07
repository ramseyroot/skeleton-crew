import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { defineTool } from "../../ports/llm.ts";
import { createFixedClock } from "../clock/fixed/index.ts";
import { createMemoryLogger } from "../logger/memory/index.ts";
import { LlmInputSchema } from "../../ports/llm.ts";
import type { Message } from "../../ports/llm.ts";
import { checkAccepts, count, ensureCallIds, fromBase64, fetchWithTimeout, inputError, invalidOutput, keepOfferedCalls, logCall, mediaLog, mediaStats, normalizeInput, parseJsonReply, textOf, toBase64, toJsonSchema } from "./shared.ts";

const Reply = z.object({ blocks: z.array(z.object({ kind: z.literal("text"), text: z.string().max(50) })) });

test("parseJsonReply accepts JSON and a json fence, and refuses the rest without echoing the reply", () => {
  const good = '{"blocks":[{"kind":"text","text":"hi"}]}';
  assert.equal(parseJsonReply("x", good, Reply).ok, true);
  assert.equal(parseJsonReply("x", "```json\n" + good + "\n```", Reply).ok, true);
  for (const bad of ["not json SECRET-REPLY", '{"blocks":[{"kind":"other"}]}', "[]"]) {
    const r = parseJsonReply("x", bad, Reply);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.error.kind, "upstream");
      assert.equal(r.error.retryable, false);
      assert.match(r.error.message, /^invalid_output:/);
      assert.doesNotMatch(r.error.message, /SECRET-REPLY/);
    }
  }
  assert.match(invalidOutput("openai").message, /^invalid_output:/);
});

test("keepOfferedCalls drops calls for tools that were not offered and counts them", () => {
  const tool = defineTool({ name: "look_up", description: "d", inputSchema: z.object({}), readOnly: true });
  const r = keepOfferedCalls([{ name: "look_up", input: {} }, { name: "delete_all", input: {} }], [tool]);
  assert.deepEqual(r, { calls: [{ name: "look_up", input: {} }], dropped: 1 });
  assert.deepEqual(keepOfferedCalls([{ name: "a", input: {} }], undefined), { calls: [], dropped: 1 });
});

test("count turns anything but a whole non-negative number into 0", () => {
  assert.deepEqual([count(5), count(-1), count(1.5), count("3"), count(undefined)], [5, 0, 0, 0, 0]);
});

test("toJsonSchema uses Zod's converter, and the gemini dialect keeps only accepted keywords", () => {
  const schema = z.object({ name: z.string().min(2).max(10), kind: z.literal("a"), tag: z.string().nullable(), n: z.number().int().min(1) });
  const standard = toJsonSchema(schema);
  assert.equal(standard.type, "object");
  assert.equal("$schema" in standard, false);
  const gem = toJsonSchema(schema, "gemini") as { properties: Record<string, Record<string, unknown>>; additionalProperties?: unknown };
  assert.equal("additionalProperties" in gem, false);
  assert.equal("minLength" in (gem.properties.name as object), false);
  assert.deepEqual(gem.properties.kind?.enum, ["a"]);
  assert.equal(gem.properties.tag?.nullable, true);
  assert.equal(gem.properties.n?.minimum, 1);
});

test("logCall writes one entry with the facts and no prompt, reply or tool input", () => {
  const logger = createMemoryLogger({ env: "local", clock: createFixedClock("2026-12-07T00:00:00.000Z") });
  logCall(logger, "anthropic", "m-1", { inputTokens: 3, outputTokens: 4, droppedToolCalls: 0 }, 12.4, "ok");
  assert.equal(logger.entries.length, 1);
  assert.deepEqual(logger.entries[0]?.data, { adapter: "anthropic", model: "m-1", inputTokens: 3, outputTokens: 4, ms: 12, result: "ok" });
  assert.equal(logger.entries[0]?.input, undefined);
  logCall(undefined, "x", "m", null, 1, "ok");
});

test("fetchWithTimeout maps a failure to a retryable network error and passes a response through", async () => {
  const bad = (async () => {
    throw new Error("boom with secret-key");
  }) as unknown as typeof fetch;
  const r = await fetchWithTimeout("openai", bad, "https://x", {}, 100);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.error.kind, "network");
    assert.equal(r.error.retryable, true);
    assert.doesNotMatch(r.error.message, /secret-key/);
  }
  const good = (async () => new Response("{}")) as unknown as typeof fetch;
  assert.equal((await fetchWithTimeout("openai", good, "https://x", {}, 100)).ok, true);
});

// ---- llm-media ----

const png = new Uint8Array([1, 2, 3, 4]);
const userImage: Message = { role: "user", parts: [{ kind: "text", text: "see" }, { kind: "image", mimeType: "image/png", data: png }, { kind: "file", mimeType: "application/pdf", data: png, name: "SECRET.pdf" }] };

test("normalizeInput turns prompt, parts and messages into one message list", () => {
  const parse = (input: object) => {
    const r = LlmInputSchema.safeParse({ maxOutputTokens: 10, ...input });
    assert.ok(r.success);
    return normalizeInput(r.data);
  };
  const a = parse({ prompt: "hi", system: "sys" });
  assert.deepEqual(a.messages, [{ role: "user", parts: [{ kind: "text", text: "hi" }] }]);
  assert.equal(a.system, "sys");
  assert.equal(a.timeoutMs, 8000);
  assert.deepEqual(parse({ parts: userImage.role === "user" ? userImage.parts : [] }).messages, [userImage]);
  assert.deepEqual(parse({ messages: [userImage] }).messages, [userImage]);
  assert.equal("system" in parse({ prompt: "hi" }), false);
});

test("inputError keeps only our fixed texts, never a value from the input", () => {
  const r = LlmInputSchema.safeParse({ maxOutputTokens: 10, parts: [{ kind: "image", mimeType: "image/bmp", data: png }] });
  assert.ok(!r.success);
  const e = inputError("openai", r.error);
  assert.equal(e.kind, "validation");
  assert.equal(e.message, "the input is not valid: image type is not allowed");
  const structural = LlmInputSchema.safeParse({ maxOutputTokens: 10, parts: [{ kind: "image", mimeType: "image/png", data: "SECRET-BYTES" }] });
  assert.ok(!structural.success);
  assert.equal(inputError("openai", structural.error).message, "the input is not valid");
});

test("checkAccepts refuses a part kind the adapter does not take, and names the kind only", () => {
  assert.equal(checkAccepts("x", ["text", "image", "file"], [userImage]), null);
  const e = checkAccepts("x", ["text"], [userImage]);
  assert.equal(e?.kind, "validation");
  assert.equal(e?.message, "this adapter does not accept image parts");
  assert.equal(checkAccepts("x", [], [{ role: "assistant", parts: [{ kind: "text", text: "a" }] }]), null);
});

test("toBase64 matches Buffer for small and large inputs", () => {
  assert.equal(toBase64(new Uint8Array(0)), "");
  assert.equal(toBase64(png), Buffer.from(png).toString("base64"));
  const big = new Uint8Array(100000).map((_, i) => i % 251);
  assert.equal(toBase64(big), Buffer.from(big).toString("base64"));
});

test("mediaStats and mediaLog count media parts and bytes, and log nothing for a text call", () => {
  assert.deepEqual(mediaStats([userImage]), { parts: 2, bytes: 8 });
  assert.deepEqual(mediaLog([userImage]), { parts: 2, mediaBytes: 8 });
  assert.equal(mediaLog([{ role: "user", parts: [{ kind: "text", text: "hi" }] }]), undefined);
});

test("logCall adds the extra fields only when they are given", () => {
  const logger = createMemoryLogger({ env: "local", clock: createFixedClock("2026-12-07T00:00:00.000Z") });
  logCall(logger, "x", "m", null, 1, "ok", { parts: 2, mediaBytes: 8 });
  assert.deepEqual(logger.entries[0]?.data, { adapter: "x", model: "m", inputTokens: 0, outputTokens: 0, ms: 1, result: "ok", parts: 2, mediaBytes: 8 });
});

test("textOf joins the text parts of user and assistant messages", () => {
  const msgs: Message[] = [userImage, { role: "assistant", parts: [{ kind: "text", text: "ok" }] }, { role: "tool", results: [{ callId: "c", name: "t", result: "SECRET" }] }];
  assert.equal(textOf(msgs), "see\nok");
});

test("ensureCallIds keeps ids, makes missing ones and keeps every id unique", () => {
  assert.deepEqual(ensureCallIds([{ name: "a" }, { name: "b" }]).map((c) => c.id), ["call_1", "call_2"]);
  assert.deepEqual(ensureCallIds([{ id: "x", name: "a" }, { id: "x", name: "b" }, { name: "c" }]).map((c) => c.id), ["x", "call_2", "call_3"]);
});

test("fromBase64 reads base64 and returns null for text that is not base64", () => {
  assert.deepEqual(Array.from(fromBase64("AQID") ?? []), [1, 2, 3]);
  assert.deepEqual(Array.from(fromBase64("") ?? [9]), []);
  assert.equal(fromBase64("not base64 !!"), null);
});

test("keepOfferedCalls keeps the id of a call", () => {
  const tool = defineTool({ name: "look_up", description: "d", inputSchema: z.object({}), readOnly: true });
  assert.deepEqual(keepOfferedCalls([{ id: "c1", name: "look_up", input: {} }], [tool]).calls, [{ id: "c1", name: "look_up", input: {} }]);
});
