import assert from "node:assert/strict";
import { test } from "node:test";
import { createCannedLlm } from "../../../../adapters/llm/canned/index.ts";
import type { CannedRule } from "../../../../adapters/llm/canned/index.ts";
import type { Principal } from "../../../../lib/principal.ts";
import type { ChatMessage as Message } from "../../domain.ts";
import type { ChatSettings } from "../../domain.ts";
import { SUMMARY_INSTRUCTION, SYSTEM_PROMPT } from "../../settings.ts";
import { assistantMsg, makeTestPorts, spyLlm, testSettings, toolMsg, userMsg } from "../../testing.ts";
import { summarizeChat } from "./chat.summarize.ts";

const principal: Principal = { kind: "user", accountId: "a1", role: "user" };

type Due = { older: Message[]; keep: Message[]; previousSummary: string | null; upToSeq: number };

async function run(rules: CannedRule[], due: Due | null, settings: ChatSettings = testSettings({ memory: "summary" })) {
  const spy = spyLlm(createCannedLlm(rules));
  const made = await makeTestPorts({ llm: spy.llm });
  const result = await summarizeChat.execute(
    {
      principal,
      conversationId: "c1",
      limit: 100,
      settings,
      system: SYSTEM_PROMPT,
      messages: due ? [...due.older, ...due.keep] : [userMsg("hi")],
      windowMessages: [userMsg("hi")],
      due,
    },
    { stripId: "s", ports: made.ports },
  );
  return { result, spy, logger: made.logger };
}

const due = (older: Message[], previousSummary: string | null = null): Due => ({ older, keep: [userMsg("kept")], previousSummary, upToSeq: older.length });

test("nothing due: no model call and no summary", async () => {
  const { result, spy } = await run([{ match: /[\s\S]*/, text: "unused" }], null);
  assert.equal(result.ok && result.value.summary, null);
  assert.equal(result.ok && result.value.failedKind, null);
  assert.equal(spy.inputs.length, 0);
});

test("a summary is due: one call with the fixed instruction, and the reply becomes the summary", async () => {
  const { result, spy } = await run([{ match: "User: hello", text: "  They said hello.  " }], due([userMsg("hello"), assistantMsg("hi there")]));
  assert.equal(result.ok && result.value.summary?.text, "They said hello.");
  assert.equal(result.ok && result.value.summary?.upToSeq, 2);
  assert.equal(result.ok && result.value.failedKind, null);
  assert.equal(spy.inputs.length, 1);
  assert.equal(spy.inputs[0]?.system, SUMMARY_INSTRUCTION);
  assert.equal(spy.inputs[0]?.maxOutputTokens, 400);
  assert.equal(spy.inputs[0]?.prompt, "User: hello\nAssistant: hi there");
});

test("the old summary comes first, tool results are left out, and a tool call keeps only its name", async () => {
  const messages = [userMsg("find it"), assistantMsg("", [{ id: "c1", name: "lookup", input: { secret: "SECRET-INPUT" } }]), toolMsg("c1", "SECRET-RESULT"), assistantMsg("found")];
  const { spy } = await run([{ match: /[\s\S]*/, text: "ok" }], due(messages, "old gist"));
  const prompt = spy.inputs[0]?.prompt ?? "";
  assert.equal(prompt, "Earlier summary: old gist\nUser: find it\nAssistant used tool lookup\nAssistant: found");
  assert.equal(prompt.includes("SECRET"), false);
});

test("a failed call does not fail the step: no summary, the kind is returned, and only the kind is logged", async () => {
  const { result, logger } = await run([{ fail: "upstream", retryable: true }], due([userMsg("my private words"), assistantMsg("a private reply")]));
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.value.summary, null);
  assert.equal(result.ok && result.value.failedKind, "upstream");
  const logged = JSON.stringify(logger.entries);
  assert.ok(logged.includes("summary failed: upstream"));
  assert.equal(logged.includes("private"), false, "no conversation text in any log entry");
});

test("an empty reply is a failure too", async () => {
  const older = [userMsg("a"), assistantMsg("b")];
  const empty = await run([{ match: /[\s\S]*/, text: "   " }], due(older));
  assert.equal(empty.result.ok && empty.result.value.failedKind, "empty");
  assert.equal(empty.result.ok && empty.result.value.summary, null);
});

test("the error of the port is not returned, whatever its kind", async () => {
  for (const kind of ["forbidden", "rate_limited", "network", "validation"] as const) {
    const { result } = await run([{ fail: kind }], due([userMsg("a"), assistantMsg("b")]));
    assert.equal(result.ok, true, kind);
    assert.equal(result.ok && result.value.failedKind, kind);
  }
});

test("the rest of the input passes through unchanged", async () => {
  const d = due([userMsg("a"), assistantMsg("b")]);
  const { result } = await run([{ match: /[\s\S]*/, text: "gist" }], d);
  assert.deepEqual(result.ok && result.value.due, d);
  assert.deepEqual(result.ok && result.value.windowMessages, [userMsg("hi")]);
});
