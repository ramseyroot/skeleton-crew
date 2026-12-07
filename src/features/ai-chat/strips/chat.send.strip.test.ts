import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { limitAbilities } from "../../../adapters/llm/abilities.ts";
import { createCannedLlm } from "../../../adapters/llm/canned/index.ts";
import type { CannedRule } from "../../../adapters/llm/canned/index.ts";
import type { Principal } from "../../../lib/principal.ts";
import { runStrip } from "../../../lib/strip.ts";
import { defineTool } from "../../../ports/llm.ts";
import { loadRows, parseMessage, parseSummary } from "../domain.ts";
import { messageText } from "../pure.ts";
import { SUMMARY_HEADING, SYSTEM_PROMPT } from "../settings.ts";
import { chatTools } from "../tools.ts";
import { DATABASE_KINDS, assistantMsg, makeTestPorts, seedConversation, spyLlm, userMsg } from "../testing.ts";
import type { DatabaseKind } from "../testing.ts";
import { chatSend } from "./chat.send.strip.ts";
import { chatStart } from "./chat.start.strip.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`chat.send [db ${database}]: ${name}`, () => body(database));
}

const accountOf = (p: Principal): string => (p.kind === "anonymous" ? "" : p.accountId);
const reply = (text: string): CannedRule[] => [{ match: /[\s\S]*/, text }];
/** A summary call has a prompt of lines that start with `User:` or `Earlier summary:`. A reply call has plain messages. */
const SUMMARY_CALL = /^(User:|Earlier summary:)/;

async function setup(database: DatabaseKind, rules: CannedRule[]) {
  const spy = spyLlm(createCannedLlm(rules));
  const t = await makeTestPorts({ database, llm: spy.llm });
  const started = await runStrip(chatStart, t.ports, { principal: t.principals.ada });
  if (!started.ok) throw new Error("start failed");
  return { ...t, spy, id: started.value.id };
}

matrix("sends a message, stores the user and assistant rows in order, and returns the reply", async (database) => {
  const t = await setup(database, [{ match: "hello", text: "Hi, Ada." }]);
  try {
    const r = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "  hello  " });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.value.text, "Hi, Ada.");
    assert.deepEqual(r.value.pending, []);
    assert.equal(r.value.model, "canned-1");
    assert.equal(t.spy.inputs.length, 1);
    assert.equal(t.spy.inputs[0]?.system, SYSTEM_PROMPT);
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    assert.deepEqual(rows.ok && rows.value.map((x) => [x.seq, x.role]).sort(), [[1, "user"], [2, "assistant"]]);
    const stored = rows.ok ? rows.value.map((x) => parseMessage(x.content)) : [];
    assert.deepEqual(stored.map((m) => (m ? messageText(m) : "")).sort(), ["Hi, Ada.", "hello"]);
    const conv = await t.ports.database.read("conversations").get(t.id);
    assert.notEqual(conv.ok && conv.value, null);
  } finally {
    t.cleanup();
  }
});

matrix("a second send includes the history in the model input", async (database) => {
  const t = await setup(database, reply("ok"));
  try {
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "first question" });
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "second question" });
    assert.deepEqual(t.spy.inputs[1]?.messages?.map((m) => (m.role === "tool" ? "" : messageText(m as never))), ["first question", "ok", "second question"]);
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    assert.deepEqual(rows.ok && rows.value.map((x) => x.seq).sort(), [1, 2, 3, 4]);
  } finally {
    t.cleanup();
  }
});

matrix("a stranger and a missing id get the same not_found toast, with no model call and nothing stored", async (database) => {
  const t = await setup(database, reply("ok"));
  try {
    const stranger = await runStrip(chatSend, t.ports, { principal: t.principals.grace, conversationId: t.id, text: "hi" });
    const missing = await runStrip(chatSend, t.ports, { principal: t.principals.grace, conversationId: "nope", text: "hi" });
    assert.equal(stranger.ok || missing.ok, false);
    if (!stranger.ok && !missing.ok) {
      assert.deepEqual(stranger.display, { type: "toast", message: "That conversation was not found." });
      assert.deepEqual(stranger.display, missing.display);
      assert.equal(stranger.error.message, missing.error.message);
    }
    assert.equal(t.spy.inputs.length, 0);
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    assert.equal(rows.ok && rows.value.length, 0);
  } finally {
    t.cleanup();
  }
});

matrix("a message of 0 or over 4000 characters and a bad input limit are toasts before any model call", async (database) => {
  const t = await setup(database, reply("ok"));
  try {
    for (const text of ["", "x".repeat(4001)]) {
      const r = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text });
      assert.equal(!r.ok && r.display.type, "toast");
    }
    const bad = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "hi", inputLimit: 0 });
    assert.equal(!bad.ok && bad.error.kind, "validation");
    assert.equal(t.spy.inputs.length, 0);
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    assert.equal(rows.ok && rows.value.length, 0);
  } finally {
    t.cleanup();
  }
});

matrix("the daily cap: the send over it is rate_limited with no model call", async (database) => {
  const t = await setup(database, reply("ok"));
  try {
    const settings = { dailyCap: 2 };
    const send = (text: string) => runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text, settings });
    assert.equal((await send("one")).ok, true);
    assert.equal((await send("two")).ok, true);
    const third = await send("three");
    assert.equal(!third.ok && third.error.kind, "rate_limited");
    assert.equal(!third.ok && third.error.retryable, true);
    assert.equal(t.spy.inputs.length, 2);
    t.clock.advance(24 * 60 * 60 * 1000);
    assert.equal((await send("next day")).ok, true, "a new UTC day starts again");
  } finally {
    t.cleanup();
  }
});

matrix("the row cap: a full conversation is a toast that says to start a new one", async (database) => {
  const t = await setup(database, reply("ok"));
  try {
    const settings = { maxRows: 4 };
    const send = (text: string) => runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text, settings });
    await send("one");
    await send("two");
    const third = await send("three");
    assert.equal(!third.ok && third.display.type === "toast" && third.display.message, "This conversation is full. Start a new one.");
    assert.equal(t.spy.inputs.length, 2);
  } finally {
    t.cleanup();
  }
});

matrix("a failed model call keeps the user row, stores no assistant row, and returns the error with its kind and retry flag", async (database) => {
  const t = await setup(database, [{ fail: "upstream", retryable: true }]);
  try {
    const r = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "my question" });
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.error.kind, "upstream");
      assert.equal(r.error.retryable, true);
    }
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    assert.deepEqual(rows.ok && rows.value.map((x) => x.role), ["user"]);
  } finally {
    t.cleanup();
  }
});

matrix("without the `chat` ability the port answers forbidden, and the user row stays", async (database) => {
  const t = await setup(database, reply("ok"));
  try {
    t.ports.llm = limitAbilities(t.ports.llm, ["text", "json"]);
    const r = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "hi" });
    assert.equal(!r.ok && r.error.kind, "forbidden");
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    assert.equal(rows.ok && rows.value.length, 1);
  } finally {
    t.cleanup();
  }
});

matrix("a message too long for the input limit is refused before any model call, and a lower limit drops older turns", async (database) => {
  const t = await setup(database, reply("ok"));
  try {
    const tooLong = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "x".repeat(400), inputLimit: 50 });
    assert.equal(!tooLong.ok && tooLong.display.type === "toast" && tooLong.display.message, "That message is too long for the input limit.");
    assert.equal(t.spy.inputs.length, 0);
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "a".repeat(200) });
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "b".repeat(200) });
    const before = t.spy.inputs.length;
    const limited = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "c".repeat(100), inputLimit: 120 });
    assert.equal(limited.ok, true);
    const sent = t.spy.inputs[before]?.messages ?? [];
    assert.equal(sent.length < 7, true, "older messages were dropped");
    assert.equal(messageText(sent[sent.length - 1] as never), "c".repeat(100));
    assert.equal(sent[0]?.role, "user");
  } finally {
    t.cleanup();
  }
});

matrix("a limit above the default is ignored", async (database) => {
  const t = await setup(database, reply("ok"));
  try {
    const r = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "x".repeat(600), inputLimit: 100000, settings: { inputLimit: 100 } });
    assert.equal(!r.ok && r.error.kind, "validation");
    assert.equal(t.spy.inputs.length, 0);
  } finally {
    t.cleanup();
  }
});

matrix("memory `window` sends only the last messages", async (database) => {
  const t = await setup(database, reply("ok"));
  try {
    const messages = [];
    for (let i = 1; i <= 10; i++) messages.push(userMsg(`q${i}`), assistantMsg(`a${i}`));
    await seedConversation(t.ports, accountOf(t.principals.ada), "big", messages);
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: "big", text: "latest", settings: { windowSize: 4 } });
    const sent = (t.spy.inputs[0]?.messages ?? []).map((m) => messageText(m as never));
    assert.deepEqual(sent, ["q10", "a10", "latest"]);
  } finally {
    t.cleanup();
  }
});

matrix("memory `summary`: a due summary is made, stored, and used in place of the older turns", async (database) => {
  const t = await setup(database, [{ match: SUMMARY_CALL, text: "They talked about ten topics." }, ...reply("Noted.")]);
  try {
    const messages = [];
    for (let i = 1; i <= 8; i++) messages.push(userMsg(`question ${i} `.padEnd(40, "q")), assistantMsg(`answer ${i} `.padEnd(40, "a")));
    await seedConversation(t.ports, accountOf(t.principals.ada), "long", messages);
    const settings = { memory: "summary" as const, inputLimit: 200, keepRecent: 4 };
    const r = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: "long", text: "and now?", settings });
    assert.equal(r.ok && r.value.text, "Noted.");
    assert.equal(t.spy.inputs.length, 2, "one summary call and one reply call");
    assert.equal(t.spy.inputs[0]?.system?.startsWith("Summarize the conversation"), true);
    const rows = await loadRows(t.ports.database.read("chat_messages"), "long");
    const summaries = rows.ok ? rows.value.filter((x) => x.kind === "summary") : [];
    assert.equal(summaries.length, 1);
    const stored = parseSummary(summaries[0]?.content ?? "");
    assert.equal(stored?.text, "They talked about ten topics.");
    assert.ok((stored?.coversSeq ?? 0) >= 1);
    const replyInput = t.spy.inputs[1];
    assert.equal(replyInput?.system, `${SYSTEM_PROMPT}\n\n${SUMMARY_HEADING}\nThey talked about ten topics.`);
    const sent = (replyInput?.messages ?? []).map((m) => messageText(m as never));
    assert.equal(sent[sent.length - 1], "and now?");
    assert.ok(sent.length < 18, "older turns were replaced by the summary");
    assert.equal(replyInput?.messages?.[0]?.role, "user");
  } finally {
    t.cleanup();
  }
});

matrix("memory `summary`: the next send reuses the stored summary and makes no new one while under the trigger", async (database) => {
  const t = await setup(database, [{ match: SUMMARY_CALL, text: "Gist one." }, ...reply("Noted.")]);
  try {
    const messages = [];
    for (let i = 1; i <= 8; i++) messages.push(userMsg(`question ${i} `.padEnd(40, "q")), assistantMsg(`answer ${i} `.padEnd(40, "a")));
    await seedConversation(t.ports, accountOf(t.principals.ada), "long", messages);
    const settings = { memory: "summary" as const, inputLimit: 200, keepRecent: 4 };
    await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: "long", text: "and now?", settings });
    const calls = t.spy.inputs.length;
    const second = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: "long", text: "ok", settings });
    assert.equal(second.ok, true);
    assert.equal(t.spy.inputs.length, calls + 1, "only the reply call");
    assert.ok(t.spy.inputs[calls]?.system?.includes("Gist one."));
  } finally {
    t.cleanup();
  }
});

matrix("memory `summary`: a rolling summary carries the old summary into the new one", async (database) => {
  const t = await setup(database, [{ match: SUMMARY_CALL, text: "Rolled gist." }, ...reply("Noted.")]);
  try {
    const messages = [];
    for (let i = 1; i <= 10; i++) messages.push(userMsg(`question ${i} `.padEnd(40, "q")), assistantMsg(`answer ${i} `.padEnd(40, "a")));
    await seedConversation(t.ports, accountOf(t.principals.ada), "long", messages, [{ coversSeq: 4, text: "Old gist." }]);
    const settings = { memory: "summary" as const, inputLimit: 150, keepRecent: 4 };
    const r = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: "long", text: "go on", settings });
    assert.equal(r.ok, true);
    assert.ok(t.spy.inputs[0]?.prompt?.startsWith("Earlier summary: Old gist."));
    const rows = await loadRows(t.ports.database.read("chat_messages"), "long");
    assert.equal(rows.ok && rows.value.filter((x) => x.kind === "summary").length, 2, "rows are never replaced");
  } finally {
    t.cleanup();
  }
});

matrix("memory `summary`: a failed summary does not fail the send, stores no summary and logs only a kind", async (database) => {
  const t = await setup(database, [{ match: SUMMARY_CALL, fail: "upstream", retryable: true }, ...reply("Noted.")]);
  try {
    const messages = [];
    for (let i = 1; i <= 8; i++) messages.push(userMsg(`PRIVATE question ${i} `.padEnd(40, "q")), assistantMsg(`PRIVATE answer ${i} `.padEnd(40, "a")));
    await seedConversation(t.ports, accountOf(t.principals.ada), "long", messages);
    const settings = { memory: "summary" as const, inputLimit: 200, keepRecent: 4, windowSize: 6 };
    const r = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: "long", text: "still there?", settings });
    assert.equal(r.ok && r.value.text, "Noted.");
    const rows = await loadRows(t.ports.database.read("chat_messages"), "long");
    assert.equal(rows.ok && rows.value.filter((x) => x.kind === "summary").length, 0);
    assert.equal(t.spy.inputs.length, 2);
    const sent = t.spy.inputs[1]?.messages ?? [];
    assert.ok(sent.length <= 6, "the window cut was used");
    const logged = JSON.stringify(t.logger.entries);
    assert.ok(logged.includes("summary failed: upstream"));
    assert.equal(logged.includes("PRIVATE"), false);
  } finally {
    t.cleanup();
  }
});

matrix("memory `summary`: with no room under the daily cap, no summary call is made", async (database) => {
  const t = await setup(database, [{ match: SUMMARY_CALL, text: "never" }, ...reply("Noted.")]);
  try {
    const messages = [];
    for (let i = 1; i <= 8; i++) messages.push(userMsg(`question ${i} `.padEnd(40, "q")), assistantMsg(`answer ${i} `.padEnd(40, "a")));
    await seedConversation(t.ports, accountOf(t.principals.ada), "long", messages);
    // 8 user rows are stored today. The cap is 10: the new message makes 9, which leaves one place, then two summaries would not fit.
    const settings = { memory: "summary" as const, inputLimit: 200, keepRecent: 4, dailyCap: 9 };
    const r = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: "long", text: "now", settings });
    assert.equal(r.ok, true);
    assert.equal(t.spy.inputs.length, 1, "only the reply call");
  } finally {
    t.cleanup();
  }
});

matrix("tool calls come back as pending and are stored with the assistant message, and a new message waits for the results", async (database) => {
  const tool = defineTool({ name: "lookup", description: "Looks something up", inputSchema: z.object({ q: z.string() }), readOnly: true });
  chatTools.push(tool);
  const t = await setup(database, [{ match: /[\s\S]*/, toolCalls: [{ id: "call-1", name: "lookup", input: { q: "weather" } }] }]);
  try {
    const r = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "what is the weather?" });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.deepEqual(r.value.pending, [{ id: "call-1", name: "lookup", input: { q: "weather" } }]);
    assert.equal(r.value.text, "");
    assert.equal(t.spy.inputs[0]?.tools?.length, 1);
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    const assistant = rows.ok ? rows.value.find((x) => x.role === "assistant") : undefined;
    assert.deepEqual(parseMessage(assistant?.content ?? ""), { role: "assistant", parts: [], toolCalls: [{ id: "call-1", name: "lookup", input: { q: "weather" } }] });
    const again = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text: "hello?" });
    assert.equal(!again.ok && again.error.kind, "validation");
    assert.equal(t.spy.inputs.length, 1, "no second model call");
  } finally {
    chatTools.length = 0;
    t.cleanup();
  }
});

matrix("two sends at once: one gets a retryable conflict and the user rows are numbered without a gap", async (database) => {
  const t = await setup(database, reply("ok"));
  try {
    const send = (text: string) => runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: t.id, text });
    const results = await Promise.all([send("one"), send("two")]);
    const failed = results.filter((x) => !x.ok);
    for (const f of failed) {
      assert.equal(!f.ok && f.error.kind, "conflict");
      assert.equal(!f.ok && f.error.retryable, true);
    }
    const rows = await loadRows(t.ports.database.read("chat_messages"), t.id);
    const seqs = rows.ok ? rows.value.map((x) => x.seq).sort((a, b) => a - b) : [];
    assert.deepEqual(seqs, Array.from({ length: seqs.length }, (_, i) => i + 1));
    assert.equal(new Set(seqs).size, seqs.length);
    const retry = await send("two");
    assert.equal(retry.ok, true);
  } finally {
    t.cleanup();
  }
});

matrix("no message text, summary text or reply text reaches a log entry or an error", async (database) => {
  const t = await setup(database, [{ match: SUMMARY_CALL, text: "SECRET-SUMMARY" }, ...reply("SECRET-REPLY")]);
  try {
    const messages = [];
    for (let i = 1; i <= 8; i++) messages.push(userMsg(`SECRET-OLD ${i} `.padEnd(40, "q")), assistantMsg(`SECRET-OLDER ${i} `.padEnd(40, "a")));
    await seedConversation(t.ports, accountOf(t.principals.ada), "long", messages);
    const settings = { memory: "summary" as const, inputLimit: 200, keepRecent: 4 };
    const ok = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: "long", text: "SECRET-NEW", settings });
    const bad = await runStrip(chatSend, t.ports, { principal: t.principals.ada, conversationId: "long", text: "SECRET-" + "x".repeat(4100) });
    assert.equal(ok.ok, true);
    assert.equal(bad.ok, false);
    assert.ok(t.logger.entries.length > 0);
    assert.equal(/SECRET/.test(JSON.stringify(t.logger.entries)), false);
    assert.equal(/SECRET/.test(JSON.stringify(!bad.ok ? { e: bad.error, d: bad.display } : {})), false);
    assert.equal(/SECRET/.test(JSON.stringify(t.reporter)), false);
  } finally {
    t.cleanup();
  }
});

test("chat.send: a caller with no sign-in is unauthorized and nothing is stored", async () => {
  const t = await setup("memory", reply("ok"));
  const r = await runStrip(chatSend, t.ports, { principal: { kind: "anonymous", ip: "1.1.1.1" }, conversationId: t.id, text: "hi" });
  assert.equal(!r.ok && r.error.kind, "unauthorized");
  assert.equal(t.spy.inputs.length, 0);
  t.cleanup();
});
