import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatMessage as Message } from "./domain.ts";
import type { StoredRow } from "./domain.ts";
import { SUMMARY_HEADING, SYSTEM_PROMPT } from "./settings.ts";
import {
  buildSystem,
  dayKeyOf,
  estimateInput,
  estimateTokens,
  messageText,
  nextSeq,
  pendingCalls,
  readRows,
  slotOf,
  startAtUser,
  summarySlotOf,
  toolRounds,
  windowCut,
} from "./pure.ts";

const user = (text: string): Message => ({ role: "user", parts: [{ kind: "text", text }] });
const assistant = (text: string, calls?: { id: string; name: string; input: unknown }[]): Message =>
  calls ? { role: "assistant", parts: text === "" ? [] : [{ kind: "text", text }], toolCalls: calls } : { role: "assistant", parts: [{ kind: "text", text }] };
const tool = (id: string, result: unknown): Message => ({ role: "tool", results: [{ callId: id, name: "lookup", result }] });

function row(seq: number, message: Message): StoredRow {
  return { id: `r${seq}`, seq, kind: "message", role: message.role, content: JSON.stringify(message), createdAt: "2026-11-23T12:00:00.000Z" };
}

test("estimateTokens: characters divided by 4, rounded up", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcde"), 2);
});

test("messageText: text parts, tool call names and inputs, tool results", () => {
  assert.equal(messageText(user("hello")), "hello");
  assert.equal(messageText(assistant("ok", [{ id: "c1", name: "lookup", input: { q: 1 } }])), 'ok\nlookup {"q":1}');
  assert.equal(messageText(tool("c1", { a: 2 })), 'lookup {"a":2}');
});

test("dayKeyOf, slotOf and summarySlotOf build the unique keys", () => {
  assert.equal(dayKeyOf("acct-1", "2026-11-23T23:59:59.000Z"), "acct-1:2026-11-23");
  assert.equal(slotOf("c1", 7), "c1:000007");
  assert.equal(summarySlotOf("c1", 12), "c1:s000012");
  assert.notEqual(slotOf("c1", 7), summarySlotOf("c1", 7));
});

test("slots of one conversation sort in order of seq", () => {
  const slots = [10, 2, 1, 100].map((n) => slotOf("c1", n)).sort();
  assert.deepEqual(slots, [1, 2, 10, 100].map((n) => slotOf("c1", n)));
});

test("readRows: messages in order of seq, the latest summary, and unreadable rows skipped", () => {
  const rows: StoredRow[] = [
    row(2, assistant("two")),
    row(1, user("one")),
    { id: "s1", seq: 0, kind: "summary", role: "summary", content: JSON.stringify({ text: "older", coversSeq: 1 }), createdAt: "t" },
    { id: "s2", seq: 0, kind: "summary", role: "summary", content: JSON.stringify({ text: "newer", coversSeq: 2 }), createdAt: "t" },
    { id: "bad", seq: 3, kind: "message", role: "user", content: "not json", createdAt: "t" },
  ];
  const { entries, summary } = readRows(rows);
  assert.deepEqual(entries.map((e) => e.seq), [1, 2]);
  assert.deepEqual(summary, { text: "newer", coversSeq: 2 });
});

test("nextSeq: the highest message seq plus one, and summaries do not count", () => {
  assert.equal(nextSeq([]), 1);
  const rows: StoredRow[] = [row(1, user("a")), row(2, assistant("b")), { id: "s", seq: 0, kind: "summary", role: "summary", content: "{}", createdAt: "t" }];
  assert.equal(nextSeq(rows), 3);
});

test("startAtUser steps forward to the first user message", () => {
  const items = [assistant("a"), tool("c", 1), user("u"), assistant("b")];
  assert.deepEqual(startAtUser(items).map((m) => m.role), ["user", "assistant"]);
  assert.deepEqual(startAtUser([assistant("a")]), []);
});

test("windowCut: the last messages, starting with a user message", () => {
  const messages = [user("1"), assistant("2"), user("3"), assistant("4"), user("5")];
  assert.deepEqual(windowCut(messages, 3).map(messageText), ["3", "4", "5"]);
  assert.deepEqual(windowCut(messages, 2).map(messageText), ["5"], "the cut steps forward past the assistant turn");
});

test("windowCut never starts on a tool result, so a call is never split from its result", () => {
  const messages = [user("1"), assistant("", [{ id: "c1", name: "lookup", input: {} }]), tool("c1", "r"), assistant("done"), user("next")];
  const cut = windowCut(messages, 3);
  assert.equal(cut[0]?.role, "user");
  assert.deepEqual(cut.map(messageText), ["next"]);
});

test("windowCut with no user message in the cut falls back to the last user message", () => {
  const messages = [user("ask"), assistant("", [{ id: "c1", name: "lookup", input: {} }]), tool("c1", "r")];
  assert.deepEqual(windowCut(messages, 2).map((m) => m.role), ["user", "assistant", "tool"]);
  assert.deepEqual(windowCut([assistant("x")], 5), []);
});

test("buildSystem puts a summary under the fixed heading", () => {
  assert.equal(buildSystem(null), SYSTEM_PROMPT);
  assert.equal(buildSystem("they like tea"), `${SYSTEM_PROMPT}\n\n${SUMMARY_HEADING}\nthey like tea`);
});

test("estimateInput adds the system text and each message", () => {
  assert.equal(estimateInput("abcd", [user("abcdefgh")]), 1 + 2);
});

test("pendingCalls: the calls of a last assistant message, otherwise none", () => {
  const calls = [{ id: "c1", name: "lookup", input: {} }];
  assert.deepEqual(pendingCalls(readRows([row(1, user("a")), row(2, assistant("", calls))]).entries), calls);
  assert.deepEqual(pendingCalls(readRows([row(1, user("a")), row(2, assistant("fine"))]).entries), []);
  assert.deepEqual(pendingCalls([]), []);
});

test("toolRounds counts tool messages since the last user message", () => {
  const calls = [{ id: "c1", name: "lookup", input: {} }];
  const rows = [row(1, user("a")), row(2, assistant("", calls)), row(3, tool("c1", 1)), row(4, assistant("", calls)), row(5, tool("c1", 2))];
  assert.equal(toolRounds(readRows(rows).entries), 2);
  assert.equal(toolRounds(readRows([...rows, row(6, user("again"))]).entries), 0);
});
