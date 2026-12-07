import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "../../../../lib/principal.ts";
import type { ChatMessage as Message } from "../../domain.ts";
import { messageText } from "../../pure.ts";
import { SUMMARY_HEADING, SYSTEM_PROMPT } from "../../settings.ts";
import { assistantMsg, makeTestPorts, testSettings, toolMsg, userMsg } from "../../testing.ts";
import type { ChatSettings } from "../../domain.ts";
import { finalInput } from "./chat.finalInput.ts";

const principal: Principal = { kind: "user", accountId: "a1", role: "user" };

type Over = {
  messages: Message[];
  windowMessages?: Message[];
  limit?: number;
  system?: string;
  due?: { older: Message[]; keep: Message[]; previousSummary: string | null; upToSeq: number } | null;
  summary?: { text: string; upToSeq: number } | null;
  settings?: ChatSettings;
};

async function run(o: Over) {
  const { ports } = await makeTestPorts();
  return finalInput.execute(
    {
      principal,
      conversationId: "c1",
      limit: o.limit ?? 6000,
      settings: o.settings ?? testSettings(),
      system: o.system ?? SYSTEM_PROMPT,
      messages: o.messages,
      windowMessages: o.windowMessages ?? o.messages,
      due: o.due ?? null,
      summary: o.summary ?? null,
      failedKind: null,
    },
    { stripId: "s", ports },
  );
}

const texts = (messages: readonly Message[]): string[] => messages.map(messageText);

test("under the limit: the input is passed on unchanged", async () => {
  const messages = [userMsg("hi"), assistantMsg("hello"), userMsg("again")];
  const r = await run({ messages });
  assert.equal(r.ok && r.value.system, SYSTEM_PROMPT);
  assert.deepEqual(r.ok && texts(r.value.messages), ["hi", "hello", "again"]);
});

test("a new summary goes in the system text, and the kept messages follow", async () => {
  const keep = [userMsg("kept"), assistantMsg("reply"), userMsg("now")];
  const older = [userMsg("old"), assistantMsg("older reply")];
  const r = await run({
    messages: [...older, ...keep],
    due: { older, keep, previousSummary: null, upToSeq: 2 },
    summary: { text: "the gist", upToSeq: 2 },
  });
  assert.equal(r.ok && r.value.system, `${SYSTEM_PROMPT}\n\n${SUMMARY_HEADING}\nthe gist`);
  assert.deepEqual(r.ok && texts(r.value.messages), ["kept", "reply", "now"]);
});

test("a failed summary: the window cut is used", async () => {
  const all = [userMsg("1"), assistantMsg("2"), userMsg("3"), assistantMsg("4"), userMsg("5")];
  const r = await run({
    messages: all,
    windowMessages: [userMsg("3"), assistantMsg("4"), userMsg("5")],
    due: { older: all.slice(0, 2), keep: all.slice(2), previousSummary: null, upToSeq: 2 },
    summary: null,
  });
  assert.deepEqual(r.ok && texts(r.value.messages), ["3", "4", "5"]);
  assert.equal(r.ok && r.value.system, SYSTEM_PROMPT);
});

test("over the limit: the oldest messages are dropped, and the input starts with a user message", async () => {
  const messages = [userMsg("a".repeat(100)), assistantMsg("b".repeat(100)), userMsg("c".repeat(100)), assistantMsg("d".repeat(100)), userMsg("e".repeat(40))];
  // system 7 tokens + 25 + 25 + 25 + 25 + 10 = 117. A limit of 80 drops two messages.
  const r = await run({ messages, limit: 80 });
  assert.equal(r.ok && r.value.messages[0]?.role, "user");
  assert.deepEqual(r.ok && r.value.messages.map((m) => messageText(m).length), [100, 100, 40]);
});

test("over the limit: a drop that lands on an assistant message steps forward to a user message", async () => {
  const messages = [userMsg("a".repeat(100)), assistantMsg("b".repeat(100)), userMsg("c".repeat(100)), userMsg("d".repeat(8))];
  const r = await run({ messages, limit: 40 });
  assert.deepEqual(r.ok && texts(r.value.messages).map((t) => t[0]), ["c", "d"]);
});

test("a tool call is never split from its result: dropping skips both", async () => {
  const calls = [{ id: "c1", name: "lookup", input: {} }];
  const messages = [userMsg("a".repeat(200)), assistantMsg("", calls), toolMsg("c1", "r".repeat(200)), assistantMsg("b".repeat(40)), userMsg("last")];
  const r = await run({ messages, limit: 40 });
  assert.equal(r.ok && r.value.messages[0]?.role, "user");
  assert.deepEqual(r.ok && texts(r.value.messages), ["last"]);
});

test("while a tool turn is waiting, the last user message and what follows it are kept", async () => {
  const calls = [{ id: "c1", name: "lookup", input: {} }];
  const messages = [userMsg("old".repeat(100)), assistantMsg("reply"), userMsg("ask"), assistantMsg("", calls), toolMsg("c1", "result")];
  const r = await run({ messages, limit: 40 });
  assert.deepEqual(r.ok && r.value.messages.map((m) => m.role), ["user", "assistant", "tool"]);
});

test("the last user message alone over the limit: validation with a user message, no input", async () => {
  const r = await run({ messages: [userMsg("old"), assistantMsg("reply"), userMsg("x".repeat(400))], limit: 50 });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.error.kind, "validation");
    assert.equal(r.error.audience, "user");
    assert.equal(r.error.userMessage, "That message is too long for the input limit.");
    assert.equal(JSON.stringify(r.error).includes("xxxx"), false, "no message text in the error");
  }
});

test("exactly at the limit is allowed", async () => {
  // system 7 tokens, message 43 tokens: 50 in all.
  const r = await run({ messages: [userMsg("x".repeat(172))], limit: 50 });
  assert.equal(r.ok, true);
  const over = await run({ messages: [userMsg("x".repeat(173))], limit: 50 });
  assert.equal(over.ok, false);
});

test("more than 50 messages are cut to what the port accepts", async () => {
  const messages: Message[] = [];
  for (let i = 0; i < 40; i++) messages.push(userMsg(`q${i}`), assistantMsg(`a${i}`));
  messages.push(userMsg("last"));
  const r = await run({ messages, limit: 6000 });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.ok(r.value.messages.length <= 50);
    assert.equal(r.value.messages[0]?.role, "user");
    assert.equal(messageText(r.value.messages.at(-1) as Message), "last");
  }
});
