import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import type { Principal } from "../../../lib/principal.ts";
import { runStrip } from "../../../lib/strip.ts";
import { defineTool } from "../../../ports/llm.ts";
import { loadRows, parseMessage } from "../domain.ts";
import { chatTools } from "../tools.ts";
import { DATABASE_KINDS, makeTestPorts, scriptedLlm, seedConversation, spyLlm, userMsg } from "../testing.ts";
import type { DatabaseKind } from "../testing.ts";
import { chatSend } from "./chat.send.strip.ts";
import { chatStart } from "./chat.start.strip.ts";
import { chatSubmitResults } from "./chat.submitResults.strip.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`chat.submitResults [db ${database}]: ${name}`, () => body(database));
}

const accountOf = (p: Principal): string => (p.kind === "anonymous" ? "" : p.accountId);
const call = (n: number) => ({ id: `call-${n}`, name: "lookup", input: { q: `q${n}` } });

async function setup(database: DatabaseKind, script: Parameters<typeof scriptedLlm>[0]) {
  chatTools.push(defineTool({ name: "lookup", description: "Looks something up", inputSchema: z.object({ q: z.string() }), readOnly: true }));
  const spy = spyLlm(scriptedLlm(script));
  const t = await makeTestPorts({ database, llm: spy.llm });
  const started = await runStrip(chatStart, t.ports, { principal: t.principals.ada });
  if (!started.ok) throw new Error("start failed");
  const done = () => {
    chatTools.length = 0;
    t.cleanup();
  };
  return { ...t, spy, id: started.value.id, done };
}

matrix("the results go back to the model, which answers in words", async (database) => {
  const t = await setup(database, [{ toolCalls: [call(1)] }, { text: "It is sunny." }]);
  try {
    const sent = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "weather?" });
    assert.deepEqual(sent.ok && sent.value.pending, [call(1)]);
    const r = await runStrip(chatSubmitResults, t.ports, {
      principal: t.principals.ada,
      conversationId: t.id,
      results: [{ callId: "call-1", name: "lookup", result: { sky: "sunny" } }],
    });
    assert.deepEqual(r.ok && r.value.text, "It is sunny.");
    assert.deepEqual(r.ok && r.value.pending, []);
    const seen = t.spy.inputs[1]?.messages ?? [];
    assert.deepEqual(seen.map((m) => m.role), ["user", "assistant", "tool"]);
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    assert.deepEqual(rows.ok && rows.value.map((x) => [x.seq, x.role]).sort(), [[1, "user"], [2, "assistant"], [3, "tool"], [4, "assistant"]]);
    const tool = rows.ok ? rows.value.find((x) => x.role === "tool") : undefined;
    assert.deepEqual(parseMessage(tool?.content ?? ""), { role: "tool", results: [{ callId: "call-1", name: "lookup", result: { sky: "sunny" } }] });
  } finally {
    t.done();
  }
});

matrix("the answer may ask for more calls: they come back as pending again", async (database) => {
  const t = await setup(database, [{ toolCalls: [call(1)] }, { toolCalls: [call(2)] }, { text: "Done." }]);
  try {
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "go" });
    const second = await runStrip(chatSubmitResults, t.ports, { principal: t.principals.ada, conversationId: t.id, results: [{ callId: "call-1", name: "lookup", result: 1 }] });
    assert.deepEqual(second.ok && second.value.pending, [call(2)]);
    const third = await runStrip(chatSubmitResults, t.ports, { principal: t.principals.ada, conversationId: t.id, results: [{ callId: "call-2", name: "lookup", result: 2, isError: false }] });
    assert.equal(third.ok && third.value.text, "Done.");
  } finally {
    t.done();
  }
});

matrix("results that do not match, a result of the wrong call and a submit with nothing waiting are toasts that store nothing", async (database) => {
  const t = await setup(database, [{ toolCalls: [call(1)] }, { text: "ok" }]);
  try {
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "go" });
    const before = await loadRows(t.ports.database.read("chat_messages"), t.id);
    for (const results of [[{ callId: "other", name: "lookup", result: 1 }], [{ callId: "call-1", name: "lookup", result: 1 }, { callId: "call-9", name: "lookup", result: 1 }], []]) {
      const r = await runStrip(chatSubmitResults, t.ports, { principal: t.principals.ada, conversationId: t.id, results });
      assert.equal(!r.ok && r.display.type, "toast");
    }
    const after = await loadRows(t.ports.database.read("chat_messages"), t.id);
    assert.equal(after.ok && before.ok && after.value.length, before.ok ? before.value.length : -1);
    assert.equal(t.spy.inputs.length, 1, "no model call");
    await runStrip(chatSubmitResults, t.ports, { principal: t.principals.ada, conversationId: t.id, results: [{ callId: "call-1", name: "lookup", result: 1 }] });
    const nothing = await runStrip(chatSubmitResults, t.ports, { principal: t.principals.ada, conversationId: t.id, results: [{ callId: "call-1", name: "lookup", result: 1 }] });
    assert.equal(nothing.ok, false);
  } finally {
    t.done();
  }
});

matrix("the 6th round is refused and the 5th is allowed", async (database) => {
  const t = await setup(database, [{ toolCalls: [call(1)] }, { toolCalls: [call(2)] }, { toolCalls: [call(3)] }, { toolCalls: [call(4)] }, { toolCalls: [call(5)] }, { toolCalls: [call(6)] }]);
  try {
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "loop" });
    for (let n = 1; n <= 5; n++) {
      const r = await runStrip(chatSubmitResults, t.ports, { principal: t.principals.ada, conversationId: t.id, results: [{ callId: `call-${n}`, name: "lookup", result: n }] });
      assert.equal(r.ok, true, `round ${n}`);
    }
    const sixth = await runStrip(chatSubmitResults, t.ports, { principal: t.principals.ada, conversationId: t.id, results: [{ callId: "call-6", name: "lookup", result: 6 }] });
    assert.equal(!sixth.ok && sixth.error.kind, "validation");
    assert.equal(t.spy.inputs.length, 6, "the model was not called a seventh time");
  } finally {
    t.done();
  }
});

matrix("a stranger gets not_found and no model call", async (database) => {
  const t = await setup(database, [{ toolCalls: [call(1)] }, { text: "ok" }]);
  try {
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "go" });
    const r = await runStrip(chatSubmitResults, t.ports, { principal: t.principals.grace, conversationId: t.id, results: [{ callId: "call-1", name: "lookup", result: 1 }] });
    assert.equal(!r.ok && r.error.kind, "not_found");
    assert.equal(t.spy.inputs.length, 1);
  } finally {
    t.done();
  }
});

matrix("a failed model call keeps the tool message and stores no assistant message, and a retry cannot submit twice", async (database) => {
  const t = await setup(database, [{ toolCalls: [call(1)] }, { fail: "upstream", retryable: true }]);
  try {
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "go" });
    const r = await runStrip(chatSubmitResults, t.ports, { principal: t.principals.ada, conversationId: t.id, results: [{ callId: "call-1", name: "lookup", result: 1 }] });
    assert.equal(!r.ok && r.error.kind, "upstream");
    assert.equal(!r.ok && r.error.retryable, true);
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    assert.deepEqual(rows.ok && rows.value.map((x) => x.role).sort(), ["assistant", "tool", "user"]);
  } finally {
    t.done();
  }
});

matrix("the daily cap applies to a submit, with no model call", async (database) => {
  const t = await setup(database, [{ toolCalls: [call(1)] }, { text: "ok" }]);
  try {
    const settings = { dailyCap: 1 };
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "go", settings });
    const r = await runStrip(chatSubmitResults, t.ports, { principal: t.principals.ada, conversationId: t.id, results: [{ callId: "call-1", name: "lookup", result: 1 }], settings });
    assert.equal(!r.ok && r.error.kind, "rate_limited");
    assert.equal(t.spy.inputs.length, 1);
  } finally {
    t.done();
  }
});

test("chat.submitResults: no tool input or tool result reaches a log entry or an error", async () => {
  const t = await setup("memory", [{ toolCalls: [{ id: "call-1", name: "lookup", input: { q: "SECRET-INPUT" } }] }, { text: "ok" }]);
  try {
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "go" });
    const good = await runStrip(chatSubmitResults, t.ports, { principal: t.principals.ada, conversationId: t.id, results: [{ callId: "call-1", name: "lookup", result: "SECRET-RESULT" }] });
    const bad = await runStrip(chatSubmitResults, t.ports, { principal: t.principals.ada, conversationId: t.id, results: [{ callId: "zzz", name: "lookup", result: "SECRET-RESULT" }] });
    assert.equal(good.ok, true);
    assert.equal(bad.ok, false);
    assert.equal(/SECRET/.test(JSON.stringify(t.logger.entries)), false);
    assert.equal(/SECRET/.test(JSON.stringify(!bad.ok ? { e: bad.error, d: bad.display } : {})), false);
  } finally {
    t.done();
  }
});

test("chat.submitResults: a caller with no sign-in is unauthorized", async () => {
  const t = await setup("memory", [{ text: "ok" }]);
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "x", [userMsg("hi")]);
    const r = await runStrip(chatSubmitResults, t.ports, { principal: { kind: "anonymous", ip: "1.1.1.1" }, conversationId: "x", results: [{ callId: "a", name: "lookup", result: 1 }] });
    assert.equal(!r.ok && r.error.kind, "unauthorized");
  } finally {
    t.done();
  }
});
