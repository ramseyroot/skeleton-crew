import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { defineTool } from "../ports/llm.ts";
import type { Llm, LlmInput, LlmReply, Message, ToolCall } from "../ports/llm.ts";
import { err, makeError, ok } from "./result.ts";
import type { Result } from "./result.ts";
import { runToolLoop } from "./tool-loop.ts";

const where = { step: "api.test.loop", stripId: "test.strip" };
const usage = { inputTokens: 1, outputTokens: 1, droppedToolCalls: 0 };
const lookUp = defineTool({ name: "look_up", description: "Reads.", inputSchema: z.object({ q: z.string() }), readOnly: true });
const sendEmail = defineTool({ name: "send_email", description: "Sends.", inputSchema: z.object({ to: z.string() }) });
const user: Message = { role: "user", parts: [{ kind: "text", text: "go" }] };
const reply = (text: string, toolCalls: ToolCall[] = []): LlmReply => ({ text, toolCalls, model: "m", usage });

/** An Llm that answers from a list, one reply for each `complete` call, and remembers what it was asked. */
function scripted(replies: Array<Result<LlmReply>>) {
  const asked: LlmInput[] = [];
  const llm: Llm = {
    name: "scripted",
    accepts: ["text"],
    produces: ["text"],
    complete: async (input) => (asked.push(input), replies.shift() ?? ok(reply("end"))),
    completeJson: async () => err(makeError("unexpected", "x", "", "not used")),
    generateImage: async () => err(makeError("unexpected", "x", "", "not used")),
  };
  return { llm, asked };
}

const base = { maxOutputTokens: 50 };

test("runToolLoop: a reply with no tool calls ends the loop and is returned as the new message", async () => {
  const { llm } = scripted([ok(reply("hello"))]);
  const out = await runToolLoop({ llm, input: { ...base, messages: [user], tools: [lookUp] }, allowed: ["look_up"], run: async () => ok(1), where });
  assert.ok(out.ok);
  assert.equal(out.value.reply.text, "hello");
  assert.deepEqual(out.value.newMessages, [{ role: "assistant", parts: [{ kind: "text", text: "hello" }] }]);
  assert.deepEqual(out.value.pending, []);
});

test("runToolLoop: a read-only tool runs, its result goes back, and the model's next reply ends the loop", async () => {
  const call: ToolCall = { id: "c1", name: "look_up", input: { q: "rice", extra: "dropped" } };
  const { llm, asked } = scripted([ok(reply("", [call])), ok(reply("found it"))]);
  const seen: ToolCall[] = [];
  const out = await runToolLoop({
    llm,
    input: { ...base, system: "sys", messages: [user], tools: [lookUp] },
    allowed: ["look_up"],
    run: async (c) => (seen.push(c), ok({ n: 3 })),
    where,
  });
  assert.ok(out.ok);
  assert.deepEqual(seen, [{ id: "c1", name: "look_up", input: { q: "rice" } }]);
  assert.deepEqual(out.value.newMessages, [
    { role: "assistant", parts: [], toolCalls: [call] },
    { role: "tool", results: [{ callId: "c1", name: "look_up", result: { n: 3 } }] },
    { role: "assistant", parts: [{ kind: "text", text: "found it" }] },
  ]);
  assert.equal(asked.length, 2);
  assert.equal(asked[0]?.system, "sys");
  assert.equal(asked[1]?.messages?.length, 3);
});

test("runToolLoop: a tool that needs confirmation stops the loop with the pending call, and runs nothing", async () => {
  const call: ToolCall = { id: "c1", name: "send_email", input: { to: "a@example.com" } };
  const { llm } = scripted([ok(reply("", [call]))]);
  let ran = 0;
  const out = await runToolLoop({ llm, input: { ...base, messages: [user], tools: [sendEmail] }, allowed: ["send_email"], run: async () => (ran++, ok(1)), where });
  assert.ok(out.ok);
  assert.deepEqual(out.value.pending, [call]);
  assert.deepEqual(out.value.newMessages, [{ role: "assistant", parts: [], toolCalls: [call] }]);
  assert.equal(ran, 0);
});

test("runToolLoop: one pending call holds back the others of its round", async () => {
  const calls: ToolCall[] = [{ id: "c1", name: "look_up", input: { q: "a" } }, { id: "c2", name: "send_email", input: { to: "a@example.com" } }];
  const { llm } = scripted([ok(reply("", calls))]);
  let ran = 0;
  const out = await runToolLoop({ llm, input: { ...base, messages: [user], tools: [lookUp, sendEmail] }, allowed: ["look_up", "send_email"], run: async () => (ran++, ok(1)), where });
  assert.ok(out.ok);
  assert.deepEqual(out.value.pending.map((c) => c.id), ["c2"]);
  assert.equal(ran, 0);
});

test("runToolLoop: calling again with the confirmed id runs the stored calls without asking the model first", async () => {
  const call: ToolCall = { id: "c1", name: "send_email", input: { to: "a@example.com" } };
  const stored: Message[] = [user, { role: "assistant", parts: [], toolCalls: [call] }];
  const { llm, asked } = scripted([ok(reply("sent"))]);
  const seen: ToolCall[] = [];
  const out = await runToolLoop({ llm, input: { ...base, messages: stored, tools: [sendEmail] }, allowed: ["send_email"], confirmedIds: ["c1"], run: async (c) => (seen.push(c), ok({ sent: true })), where });
  assert.ok(out.ok);
  assert.deepEqual(seen, [call]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.messages?.at(-1)?.role, "tool");
  assert.deepEqual(out.value.newMessages.map((m) => m.role), ["tool", "assistant"]);
  assert.equal(out.value.reply.text, "sent");
});

test("runToolLoop: a call that fails becomes an error result with a fixed text, and the loop goes on", async () => {
  const call: ToolCall = { id: "c1", name: "look_up", input: { q: "a" } };
  const { llm } = scripted([ok(reply("", [call])), ok(reply("sorry"))]);
  const out = await runToolLoop({ llm, input: { ...base, messages: [user], tools: [lookUp] }, allowed: ["look_up"], run: async () => err(makeError("upstream", "db.x.y", "s", "SECRET internal text")), where });
  assert.ok(out.ok);
  assert.deepEqual(out.value.newMessages[1], { role: "tool", results: [{ callId: "c1", name: "look_up", result: "The action failed.", isError: true }] });
  assert.doesNotMatch(JSON.stringify(out.value.newMessages), /SECRET/);
});

test("runToolLoop: a tool that is not on the allowed list is not run and becomes an error result", async () => {
  const call: ToolCall = { id: "c1", name: "look_up", input: { q: "a" } };
  const { llm } = scripted([ok(reply("", [call])), ok(reply("ok"))]);
  let ran = 0;
  const out = await runToolLoop({ llm, input: { ...base, messages: [user], tools: [lookUp] }, allowed: [], run: async () => (ran++, ok(1)), where });
  assert.ok(out.ok);
  assert.equal(ran, 0);
  assert.equal((out.value.newMessages[1] as { results: Array<{ isError?: boolean }> }).results[0]?.isError, true);
});

test("runToolLoop: it stops after the round limit with a validation error", async () => {
  const call: ToolCall = { id: "c1", name: "look_up", input: { q: "a" } };
  const { llm, asked } = scripted([ok(reply("", [call])), ok(reply("", [{ ...call, id: "c2" }])), ok(reply("", [{ ...call, id: "c3" }]))]);
  const out = await runToolLoop({ llm, input: { ...base, messages: [user], tools: [lookUp] }, allowed: ["look_up"], run: async () => ok(1), where, maxRounds: 2 });
  assert.equal(!out.ok && out.error.kind, "validation");
  assert.equal(!out.ok && out.error.message, "the model kept asking for tools after 2 rounds");
  assert.equal(asked.length, 2);
});

test("runToolLoop: an error from the model is returned as it is", async () => {
  const { llm } = scripted([err(makeError("rate_limited", "adapter:llm/x", "", "slow", { retryable: true }))]);
  const out = await runToolLoop({ llm, input: { ...base, messages: [user], tools: [lookUp] }, allowed: ["look_up"], run: async () => ok(1), where });
  assert.deepEqual(!out.ok && [out.error.kind, out.error.retryable], ["rate_limited", true]);
});
