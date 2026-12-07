import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "../../../../lib/principal.ts";
import type { ChatMessage as Message } from "../../domain.ts";
import { messageText } from "../../pure.ts";
import { SUMMARY_HEADING, SYSTEM_PROMPT } from "../../settings.ts";
import { assistantMsg, makeTestPorts, messageRow, summaryRow, testSettings, toolMsg, userMsg } from "../../testing.ts";
import type { ChatSettings, StoredRow } from "../../domain.ts";
import { planChat } from "./chat.plan.ts";

const principal: Principal = { kind: "user", accountId: "a1", role: "user" };

async function plan(rows: StoredRow[], settings: ChatSettings, limit = settings.inputLimit, usedToday = 1) {
  const { ports } = await makeTestPorts();
  const r = await planChat.execute({ principal, conversationId: "c1", limit, settings, rows, usedToday }, { stripId: "s", ports });
  if (!r.ok) throw new Error(`plan failed: ${r.error.kind}`);
  return r.value;
}

/** n turns of user and assistant, each text of the given length. */
function turns(n: number, length = 4): Message[] {
  const out: Message[] = [];
  for (let i = 1; i <= n; i++) {
    out.push(userMsg(`q${i}`.padEnd(length, "x")), assistantMsg(`a${i}`.padEnd(length, "x")));
  }
  return out;
}
const rowsOf = (messages: Message[]): StoredRow[] => messages.map((m, i) => messageRow(i + 1, m));
const texts = (messages: readonly Message[]): string[] => messages.map(messageText);

test("window: the last windowSize messages, starting with a user message, and nothing due", async () => {
  const messages = [...turns(15), userMsg("last")];
  const planned = await plan(rowsOf(messages), testSettings({ memory: "window", windowSize: 20 }));
  assert.equal(planned.due, null);
  assert.equal(planned.system, SYSTEM_PROMPT);
  assert.equal(planned.messages.length, 19, "20 messages would start on an assistant turn, so the cut steps forward one");
  assert.equal(planned.messages[0]?.role, "user");
  assert.equal(texts(planned.messages).at(-1), "last");
});

test("window: a cut that lands on an assistant message steps forward to the next user message", async () => {
  const messages = [...turns(5), userMsg("last")];
  const planned = await plan(rowsOf(messages), testSettings({ memory: "window", windowSize: 4 }));
  assert.deepEqual(planned.messages.map((m) => m.role), ["user", "assistant", "user"]);
});

test("window: a tool result is never the first message, so a call is not split from its result", async () => {
  const messages: Message[] = [userMsg("old"), assistantMsg("", [{ id: "c1", name: "lookup", input: {} }]), toolMsg("c1", "r"), assistantMsg("done"), userMsg("next")];
  const planned = await plan(rowsOf(messages), testSettings({ memory: "window", windowSize: 3 }));
  assert.deepEqual(texts(planned.messages), ["next"]);
});

test("window: a stored summary is not used", async () => {
  const rows = [...rowsOf(turns(2)), summaryRow(2, "an old summary")];
  const planned = await plan(rows, testSettings({ memory: "window" }));
  assert.equal(planned.system, SYSTEM_PROMPT);
  assert.equal(planned.messages.length, 4);
});

test("summary: no summary yet and a short chat: all messages, the plain prompt, nothing due", async () => {
  const planned = await plan(rowsOf(turns(2)), testSettings({ memory: "summary" }));
  assert.equal(planned.system, SYSTEM_PROMPT);
  assert.equal(planned.messages.length, 4);
  assert.equal(planned.due, null);
});

test("summary: a stored summary goes in the system text under its heading, with the messages after it", async () => {
  const rows = [...rowsOf(turns(4)), summaryRow(4, "they like tea")];
  const planned = await plan(rows, testSettings({ memory: "summary" }));
  assert.equal(planned.system, `${SYSTEM_PROMPT}\n\n${SUMMARY_HEADING}\nthey like tea`);
  assert.equal(planned.messages.length, 4);
  assert.deepEqual(texts(planned.messages).slice(0, 2), ["q3xx", "a3xx"]);
  assert.equal(planned.due, null);
});

test("summary: over the trigger, a summary is due for the older messages, and the last keepRecent are kept", async () => {
  const settings = testSettings({ memory: "summary", keepRecent: 4, summaryTrigger: 0.8 });
  const messages = turns(10, 40);
  const planned = await plan(rowsOf(messages), settings, 200);
  assert.notEqual(planned.due, null);
  const due = planned.due;
  if (due === null) return;
  assert.equal(due.older.length + due.keep.length, 20);
  assert.ok(due.keep.length >= 4, "at least keepRecent messages are kept");
  assert.equal(due.keep[0]?.role, "user");
  assert.equal(due.upToSeq, due.older.length);
  assert.equal(due.previousSummary, null);
});

test("summary: under the trigger nothing is due, and exactly at the trigger nothing is due", async () => {
  const settings = testSettings({ memory: "summary", keepRecent: 2, summaryTrigger: 0.5 });
  const messages = turns(2, 40);
  const system = SYSTEM_PROMPT.length;
  const total = Math.ceil(system / 4) + messages.reduce((n, m) => n + Math.ceil(messageText(m).length / 4), 0);
  assert.equal((await plan(rowsOf(messages), settings, total * 2)).due, null, "estimate equals the trigger share");
  assert.equal((await plan(rowsOf(messages), settings, total * 4)).due, null);
  assert.notEqual((await plan(rowsOf(messages), settings, total * 2 - 2)).due, null, "just over the trigger");
});

test("summary: a rolling summary covers the old summary and the messages after it", async () => {
  const settings = testSettings({ memory: "summary", keepRecent: 2 });
  const rows = [...rowsOf(turns(8, 40)), summaryRow(4, "first summary")];
  const planned = await plan(rows, settings, 120);
  assert.ok(planned.system.includes("first summary"));
  assert.equal(planned.messages.length, 12);
  const due = planned.due;
  assert.notEqual(due, null);
  if (due === null) return;
  assert.equal(due.previousSummary, "first summary");
  assert.ok(due.upToSeq > 4, "the new summary covers more than the old one");
  assert.equal(due.older.length, due.upToSeq - 4);
});

test("summary: the kept part never starts inside a tool exchange", async () => {
  const calls = [{ id: "c1", name: "lookup", input: { q: "x".repeat(60) } }];
  const messages: Message[] = [
    userMsg("a".repeat(60)),
    assistantMsg("b".repeat(60)),
    userMsg("c".repeat(60)),
    assistantMsg("", calls),
    toolMsg("c1", "r".repeat(60)),
    assistantMsg("d".repeat(60)),
    userMsg("e".repeat(60)),
  ];
  const planned = await plan(rowsOf(messages), testSettings({ memory: "summary", keepRecent: 3 }), 100);
  const due = planned.due;
  assert.notEqual(due, null);
  if (due === null) return;
  assert.equal(due.keep[0]?.role, "user");
  assert.ok(due.keep.length >= 3);
  assert.ok(due.keep.some((m) => m.role === "tool") === due.keep.some((m) => m.role === "assistant" && (m.toolCalls?.length ?? 0) > 0), "a call and its result stay together");
});

test("summary: nothing is due when everything is within keepRecent", async () => {
  const planned = await plan(rowsOf(turns(2, 400)), testSettings({ memory: "summary", keepRecent: 8 }), 100);
  assert.equal(planned.due, null);
});

test("summary: nothing is due when the daily cap leaves no room for a summary call", async () => {
  const settings = testSettings({ memory: "summary", keepRecent: 2, dailyCap: 10 });
  const rows = rowsOf(turns(10, 40));
  assert.notEqual((await plan(rows, settings, 200, 9)).due, null, "one call of room left");
  assert.equal((await plan(rows, settings, 200, 10)).due, null, "cap reached");
});

test("the window cut is always returned, as the fallback for a failed summary", async () => {
  const planned = await plan(rowsOf(turns(15)), testSettings({ memory: "summary", windowSize: 6 }));
  assert.equal(planned.windowMessages.length, 6);
  assert.equal(planned.windowMessages[0]?.role, "user");
});
