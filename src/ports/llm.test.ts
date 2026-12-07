import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { DEFAULT_LLM_TIMEOUT_MS, LlmInputSchema, defineTool } from "./llm.ts";

const schema = z.object({ q: z.string() });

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
  const ok = LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 10 });
  assert.equal(ok.success && ok.data.timeoutMs, DEFAULT_LLM_TIMEOUT_MS);
  assert.equal(LlmInputSchema.safeParse({ prompt: "", maxOutputTokens: 10 }).success, false);
  assert.equal(LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 0 }).success, false);
  assert.equal(LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 1.5 }).success, false);
  assert.equal(LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 5, timeoutMs: -1 }).success, false);
  const fake = { name: "x", description: "d", inputSchema: schema, readOnly: false, confirm: false };
  assert.equal(LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 5, tools: [fake] }).success, false);
  const tool = defineTool({ name: "x", description: "d", inputSchema: schema });
  assert.equal(LlmInputSchema.safeParse({ prompt: "hi", maxOutputTokens: 5, tools: [tool] }).success, true);
});
