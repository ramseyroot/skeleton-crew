// The loop an app writes in its own route (docs/ai-chat.md): send, run each pending call through `runToolCall` with the
// app's own tool strip, submit the results, and stop after at most 5 rounds. A call that needs confirmation waits for a
// person. The feature has no loop of its own: this test is the documented one, with an existing strip as the stub tool.

import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import type { Principal } from "../../lib/principal.ts";
import { err, makeError, ok } from "../../lib/result.ts";
import type { Result } from "../../lib/result.ts";
import type { Ports } from "../../lib/step.ts";
import { runStrip } from "../../lib/strip.ts";
import { runToolCall } from "../../lib/tool-call.ts";
import { defineTool, toolResult } from "../../ports/llm.ts";
import type { Tool, ToolCall, ToolResult } from "../../ports/llm.ts";
import { loadRows, parseMessage } from "./domain.ts";
import { MAX_TOOL_ROUNDS } from "./settings.ts";
import { chatList } from "./strips/chat.list.strip.ts";
import { chatSend } from "./strips/chat.send.strip.ts";
import { chatStart } from "./strips/chat.start.strip.ts";
import { chatSubmitResults } from "./strips/chat.submitResults.strip.ts";
import { chatTools } from "./tools.ts";
import { DATABASE_KINDS, makeTestPorts, scriptedLlm, spyLlm } from "./testing.ts";
import type { DatabaseKind } from "./testing.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`ai-chat loop [db ${database}]: ${name}`, () => body(database));
}

type Turn = { ok: true; value: { text: string; pending: ToolCall[] } } | { ok: false; error: { kind: string } };
type Outcome =
  | { kind: "answer"; text: string; rounds: number }
  | { kind: "waiting"; pending: ToolCall[]; rounds: number }
  | { kind: "stopped"; rounds: number }
  | { kind: "error"; code: string };

/** The loop of docs/ai-chat.md. `runTool` is the app's tool strip, already bound to the signed-in principal. */
async function runLoop(
  ports: Ports,
  principal: Principal,
  conversationId: string,
  first: Turn,
  confirmed: ReadonlySet<string>,
  runTool: (call: ToolCall, input: unknown) => Promise<Result<unknown>>,
): Promise<Outcome> {
  let turn = first;
  let rounds = 0;
  for (;;) {
    if (!turn.ok) return { kind: "error", code: turn.error.kind };
    const pending = turn.value.pending;
    if (pending.length === 0) return { kind: "answer", text: turn.value.text, rounds };
    const needConfirmation = pending.filter((c) => chatTools.find((t) => t.name === c.name)?.confirm === true && !confirmed.has(c.id));
    if (needConfirmation.length > 0) return { kind: "waiting", pending: needConfirmation, rounds };
    if (rounds >= MAX_TOOL_ROUNDS) return { kind: "stopped", rounds };

    const results: ToolResult[] = [];
    for (const call of pending) {
      const outcome = await runToolCall({
        tools: chatTools,
        allowed: chatTools.map((t) => t.name),
        call,
        confirmed: confirmed.has(call.id),
        run: (input) => runTool(call, input),
        where: { step: "app.chat.route", stripId: "loop-test" },
      });
      results.push(toolResult(call, outcome));
    }
    rounds += 1;
    turn = await runStrip(chatSubmitResults, ports, { principal, conversationId, results });
  }
}

const listChats = defineTool({ name: "list_chats", description: "Lists the chats of the signed-in account", inputSchema: z.object({}), readOnly: true });
const deleteAll = defineTool({ name: "delete_all", description: "Deletes things. A person must confirm", inputSchema: z.object({}) });

async function setup(database: DatabaseKind, tools: Tool[], script: Parameters<typeof scriptedLlm>[0]) {
  chatTools.push(...tools);
  const spy = spyLlm(scriptedLlm(script));
  const t = await makeTestPorts({ database, llm: spy.llm });
  const started = await runStrip(chatStart, t.ports, { principal: t.principals.ada });
  if (!started.ok) throw new Error("start failed");
  const principal = t.principals.ada;
  /** The app's tool strip: here an existing strip, bound to the principal. */
  const runTool = (_call: ToolCall, _input: unknown) =>
    runStrip(chatList, t.ports, { principal }).then((r): Result<unknown> => (r.ok ? ok({ count: r.value.items.length }) : err(r.error)));
  const done = () => {
    chatTools.length = 0;
    t.cleanup();
  };
  return { ...t, spy, id: started.value.id, principal, runTool, done };
}

const call = (n: number, name = "list_chats") => ({ id: `call-${n}`, name, input: {} });

matrix("a read-only tool runs with no question, its result goes back, and the model answers", async (database) => {
  const t = await setup(database, [listChats], [{ toolCalls: [call(1)] }, { text: "You have 1 chat." }]);
  try {
    const first = await runStrip(chatSend, t.ports, { principal: t.principal, conversationId: t.id, text: "how many chats?" });
    const outcome = await runLoop(t.ports, t.principal, t.id, first, new Set(), t.runTool);
    assert.deepEqual(outcome, { kind: "answer", text: "You have 1 chat.", rounds: 1 });
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    const tool = rows.ok ? rows.value.find((x) => x.role === "tool") : undefined;
    assert.deepEqual(parseMessage(tool?.content ?? ""), { role: "tool", results: [{ callId: "call-1", name: "list_chats", result: { count: 1 } }] });
  } finally {
    t.done();
  }
});

matrix("a tool that needs confirmation waits for a person, and runs only after a yes", async (database) => {
  const ran: string[] = [];
  const t = await setup(database, [deleteAll], [{ toolCalls: [call(1, "delete_all")] }, { text: "Done." }]);
  try {
    const first = await runStrip(chatSend, t.ports, { principal: t.principal, conversationId: t.id, text: "clean up" });
    const run = async (c: ToolCall, input: unknown) => {
      ran.push(c.id);
      return t.runTool(c, input);
    };
    const waiting = await runLoop(t.ports, t.principal, t.id, first, new Set(), run);
    assert.deepEqual(waiting, { kind: "waiting", pending: [call(1, "delete_all")], rounds: 0 });
    assert.deepEqual(ran, [], "nothing ran");
    assert.equal(t.spy.inputs.length, 1, "no results were submitted and no second model call was made");

    // Without the yes, runToolCall itself refuses.
    const refused = await runToolCall({ tools: chatTools, allowed: ["delete_all"], call: call(1, "delete_all"), confirmed: false, run: (i) => t.runTool(call(1), i), where: { step: "app", stripId: "s" } });
    assert.equal(!refused.ok && refused.error.kind, "forbidden");

    // The person said yes: the app resumes with the stored pending calls.
    const resumed = await runLoop(t.ports, t.principal, t.id, { ok: true, value: { text: "", pending: [call(1, "delete_all")] } }, new Set(["call-1"]), run);
    assert.deepEqual(resumed, { kind: "answer", text: "Done.", rounds: 1 });
    assert.deepEqual(ran, ["call-1"]);
  } finally {
    t.done();
  }
});

matrix("the loop stops after 5 rounds, and a 6th submit is refused by the feature", async (database) => {
  const t = await setup(database, [listChats], [{ toolCalls: [call(1)] }, { toolCalls: [call(2)] }, { toolCalls: [call(3)] }, { toolCalls: [call(4)] }, { toolCalls: [call(5)] }, { toolCalls: [call(6)] }]);
  try {
    const first = await runStrip(chatSend, t.ports, { principal: t.principal, conversationId: t.id, text: "keep going" });
    const outcome = await runLoop(t.ports, t.principal, t.id, first, new Set(), t.runTool);
    assert.deepEqual(outcome, { kind: "stopped", rounds: MAX_TOOL_ROUNDS });
    assert.equal(t.spy.inputs.length, 1 + MAX_TOOL_ROUNDS);
    // An app that forgot the limit is stopped by the feature.
    const sixth = await runStrip(chatSubmitResults, t.ports, { principal: t.principal, conversationId: t.id, results: [{ callId: "call-6", name: "list_chats", result: { count: 1 } }] });
    assert.equal(!sixth.ok && sixth.error.kind, "validation");
    assert.equal(t.spy.inputs.length, 1 + MAX_TOOL_ROUNDS, "no further model call");
  } finally {
    t.done();
  }
});

matrix("a tool that fails sends a fixed failure text back, and the loop goes on", async (database) => {
  const t = await setup(database, [listChats], [{ toolCalls: [call(1)] }, { text: "I could not look that up." }]);
  try {
    const first = await runStrip(chatSend, t.ports, { principal: t.principal, conversationId: t.id, text: "list" });
    const failing = async () => err(makeError("network", "app.tool", "s", "the tool store said: SECRET-DETAIL"));
    const outcome = await runLoop(t.ports, t.principal, t.id, first, new Set(), failing);
    assert.deepEqual(outcome, { kind: "answer", text: "I could not look that up.", rounds: 1 });
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    const tool = rows.ok ? rows.value.find((x) => x.role === "tool") : undefined;
    assert.deepEqual(parseMessage(tool?.content ?? ""), { role: "tool", results: [{ callId: "call-1", name: "list_chats", result: "The action failed.", isError: true }] });
    assert.equal(JSON.stringify(rows).includes("SECRET-DETAIL"), false);
  } finally {
    t.done();
  }
});

matrix("a model error ends the loop with its kind", async (database) => {
  const t = await setup(database, [listChats], [{ toolCalls: [call(1)] }, { fail: "upstream", retryable: true }]);
  try {
    const first = await runStrip(chatSend, t.ports, { principal: t.principal, conversationId: t.id, text: "list" });
    const outcome = await runLoop(t.ports, t.principal, t.id, first, new Set(), t.runTool);
    assert.deepEqual(outcome, { kind: "error", code: "upstream" });
  } finally {
    t.done();
  }
});
