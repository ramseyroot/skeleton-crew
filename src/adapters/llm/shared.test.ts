import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { defineTool } from "../../ports/llm.ts";
import { createFixedClock } from "../clock/fixed/index.ts";
import { createMemoryLogger } from "../logger/memory/index.ts";
import { count, fetchWithTimeout, invalidOutput, keepOfferedCalls, logCall, parseJsonReply, toJsonSchema } from "./shared.ts";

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
