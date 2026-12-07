import assert from "node:assert/strict";
import { test } from "node:test";
import { createCannedLlm } from "../../../../adapters/llm/canned/index.ts";
import type { CannedRule } from "../../../../adapters/llm/canned/index.ts";
import { limitAbilities } from "../../../../adapters/llm/abilities.ts";
import type { Principal } from "../../../../lib/principal.ts";
import type { ChatMessage as Message } from "../../domain.ts";
import { SYSTEM_PROMPT } from "../../settings.ts";
import { assistantMsg, makeTestPorts, spyLlm, userMsg } from "../../testing.ts";
import { replyChat } from "./chat.reply.ts";

const principal: Principal = { kind: "user", accountId: "a1", role: "user" };

async function run(rules: CannedRule[], messages: Message[] = [userMsg("hello")], wrap?: (llm: ReturnType<typeof createCannedLlm>) => ReturnType<typeof createCannedLlm>) {
  const inner = createCannedLlm(rules);
  const spy = spyLlm(wrap ? wrap(inner) : inner);
  const made = await makeTestPorts({ llm: spy.llm });
  const result = await replyChat.execute({ principal, conversationId: "c1", system: SYSTEM_PROMPT, messages }, { stripId: "s", ports: made.ports });
  return { result, spy, logger: made.logger };
}

test("one call with the system text, the messages and 800 output tokens, and no tools by default", async () => {
  const { result, spy } = await run([{ match: "hello", text: "Hi there" }]);
  assert.equal(result.ok && result.value.text, "Hi there");
  assert.equal(result.ok && result.value.model, "canned-1");
  assert.deepEqual(result.ok && result.value.toolCalls, []);
  assert.equal(spy.inputs.length, 1);
  assert.equal(spy.inputs[0]?.system, SYSTEM_PROMPT);
  assert.equal(spy.inputs[0]?.maxOutputTokens, 800);
  assert.equal(spy.inputs[0]?.tools, undefined);
  assert.deepEqual(spy.inputs[0]?.messages, [userMsg("hello")]);
});

test("the reply carries the usage of the model", async () => {
  const { result } = await run([{ match: /[\s\S]*/, text: "abcdefgh" }]);
  assert.deepEqual(result.ok && result.value.usage, { inputTokens: 7 + 2, outputTokens: 2 });
});

test("an error of the port passes through with its kind and its retry flag", async () => {
  for (const [kind, retryable] of [["upstream", true], ["rate_limited", true], ["network", true], ["validation", false]] as const) {
    const { result } = await run([{ fail: kind, retryable }]);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.kind, kind);
      assert.equal(result.error.retryable, retryable);
      assert.equal(result.error.step, "api.chat.reply");
    }
  }
});

test("the ability `chat` is needed: the abilities wrapper answers forbidden and the step passes it on", async () => {
  const { result } = await run([{ match: /[\s\S]*/, text: "x" }], [userMsg("a"), assistantMsg("b"), userMsg("c")], (llm) =>
    limitAbilities(llm, ["text", "json"]) as ReturnType<typeof createCannedLlm>,
  );
  assert.equal(!result.ok && result.error.kind, "forbidden");
});

test("an empty reply with no tool call is an upstream error that can be tried again", async () => {
  const { result } = await run([{ match: /[\s\S]*/, text: "" }]);
  assert.equal(!result.ok && result.error.kind, "upstream");
  assert.equal(!result.ok && result.error.retryable, true);
});

test("a tool call alone is a valid reply, and it is returned as it came", async () => {
  const { chatTools } = await import("../../tools.ts");
  const { defineTool } = await import("../../../../ports/llm.ts");
  const { z } = await import("zod");
  chatTools.push(defineTool({ name: "lookup", description: "Looks something up", inputSchema: z.object({ q: z.string() }), readOnly: true }));
  try {
    const { result, spy } = await run([{ match: /[\s\S]*/, toolCalls: [{ id: "c1", name: "lookup", input: { q: "x" } }] }]);
    assert.deepEqual(result.ok && result.value.toolCalls, [{ id: "c1", name: "lookup", input: { q: "x" } }]);
    assert.equal(result.ok && result.value.text, "");
    assert.equal(spy.inputs[0]?.tools?.length, 1, "the app's tools are offered");
  } finally {
    chatTools.length = 0;
  }
});

test("no message text reaches a log entry", async () => {
  const { logger } = await run([{ match: /[\s\S]*/, text: "a reply with SECRET-TEXT" }], [userMsg("question with SECRET-TEXT")]);
  assert.ok(logger.entries.length > 0);
  assert.equal(JSON.stringify(logger.entries).includes("SECRET-TEXT"), false);
});
