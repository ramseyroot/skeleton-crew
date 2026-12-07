import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { ok } from "../../lib/result.ts";
import { ABILITIES, defineTool } from "../../ports/llm.ts";
import type { Ability, Llm } from "../../ports/llm.ts";
import { limitAbilities } from "./abilities.ts";

const usage = { inputTokens: 1, outputTokens: 1, droppedToolCalls: 0 };

function inner() {
  const calls: string[] = [];
  const llm: Llm = {
    name: "fake",
    accepts: ["text", "image"],
    produces: ["text", "image"],
    complete: async () => (calls.push("complete"), ok({ text: "t", toolCalls: [], model: "m", usage })),
    completeJson: async (_i, schema) => (calls.push("completeJson"), ok({ value: schema.parse({}), model: "m", usage })),
    generateImage: async () => (calls.push("generateImage"), ok({ images: [], model: "m", usage })),
  };
  return { llm, calls };
}

const base = { maxOutputTokens: 10 };
const text = [{ kind: "text", text: "hi" }];
const image = { kind: "image", mimeType: "image/png", data: new Uint8Array([1]) };
const tool = defineTool({ name: "look_up", description: "d", inputSchema: z.object({}), readOnly: true });
const without = (a: Ability): Ability[] => ABILITIES.filter((x) => x !== a);

test("limitAbilities keeps the name, accepts and produces of the adapter", () => {
  const { llm } = inner();
  const wrapped = limitAbilities(llm, ["text"]);
  assert.deepEqual([wrapped.name, wrapped.accepts, wrapped.produces], ["fake", llm.accepts, llm.produces]);
});

test("with every ability on, each call reaches the adapter", async () => {
  const { llm, calls } = inner();
  const w = limitAbilities(llm, ABILITIES);
  assert.equal((await w.complete({ ...base, messages: [{ role: "user", parts: [image] }] as never, tools: [tool] })).ok, true);
  assert.equal((await w.completeJson({ ...base, prompt: "x" }, z.object({}))).ok, true);
  assert.equal((await w.generateImage({ prompt: "x" })).ok, true);
  assert.deepEqual(calls, ["complete", "completeJson", "generateImage"]);
});

test("the default abilities (text and json) allow a plain prompt and checked JSON only", async () => {
  const { llm, calls } = inner();
  const w = limitAbilities(llm, ["text", "json"]);
  assert.equal((await w.complete({ ...base, prompt: "x" })).ok, true);
  assert.equal((await w.completeJson({ ...base, prompt: "x" }, z.object({}))).ok, true);
  assert.deepEqual(calls, ["complete", "completeJson"]);
});

test("each ability that is off gives forbidden, names the ability, and nothing reaches the adapter", async () => {
  const cases: Array<[Ability, () => Promise<{ ok: boolean; error?: { kind: string; retryable: boolean; message: string } }>, Llm]> = [];
  for (const ability of ["tools", "chat", "mediaIn", "text", "json", "mediaOut"] as Ability[]) {
    const { llm, calls } = inner();
    const w = limitAbilities(llm, without(ability));
    const run = {
      tools: () => w.complete({ ...base, prompt: "x", tools: [tool] }),
      chat: () => w.complete({ ...base, messages: [{ role: "user", parts: text }] as never }),
      mediaIn: () => w.complete({ ...base, parts: [image] as never }),
      text: () => w.complete({ ...base, prompt: "x" }),
      json: () => w.completeJson({ ...base, prompt: "x" }, z.object({})),
      mediaOut: () => w.generateImage({ prompt: "x" }),
    }[ability];
    const r = await run();
    assert.equal(r.ok, false, ability);
    assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable, r.error.message], ["forbidden", false, `the "${ability}" ability is off for this app`]);
    assert.deepEqual(calls, [], ability);
    cases.push([ability, run, llm]);
  }
  assert.equal(cases.length, 6);
});

test("media inside messages needs mediaIn, and an input that holds secrets is never echoed", async () => {
  const { llm, calls } = inner();
  const w = limitAbilities(llm, ["text", "chat"]);
  const r = await w.complete({ ...base, messages: [{ role: "user", parts: [{ kind: "text", text: "PRIVATE" }, image] }] as never });
  assert.equal(!r.ok && r.error.message, 'the "mediaIn" ability is off for this app');
  assert.doesNotMatch(!r.ok ? r.error.message : "", /PRIVATE/);
  assert.deepEqual(calls, []);
});

test("a malformed input is passed on, so the adapter can report it", async () => {
  const { llm, calls } = inner();
  const w = limitAbilities(llm, ["text"]);
  await w.complete({} as never);
  await w.complete(null as never);
  assert.deepEqual(calls, ["complete", "complete"]);
});
