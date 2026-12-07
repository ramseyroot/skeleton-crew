import assert from "node:assert/strict";
import { test } from "node:test";
import { INPUT_LIMIT_TOKENS } from "../../settings.ts";
import { makeTestPorts, testSettings } from "../../testing.ts";
import { parseSend } from "./chat.parseSend.ts";

async function run(extra: Record<string, unknown>, anonymous = false) {
  const { ports, principals } = await makeTestPorts();
  const principal = anonymous ? { kind: "anonymous" as const, ip: "1.1.1.1" } : principals.ada;
  return { principal, result: await parseSend.execute({ principal, conversationId: "c1", text: "hello", ...extra } as never, { stripId: "s", ports }) };
}

test("pure.chat.parseSend: trims the text and uses the default settings and limit", async () => {
  const { principal, result } = await run({ text: "  hello  " });
  assert.deepEqual(result, { ok: true, value: { principal, conversationId: "c1", text: "hello", limit: INPUT_LIMIT_TOKENS, settings: testSettings() } });
});

test("pure.chat.parseSend: 1 and 4000 characters are allowed, 0 and 4001 are not", async () => {
  assert.equal((await run({ text: "x" })).result.ok, true);
  assert.equal((await run({ text: "x".repeat(4000) })).result.ok, true);
  for (const text of ["", "   ", "x".repeat(4001)]) {
    const { result } = await run({ text });
    assert.equal(result.ok, false, `${text.length} characters`);
    if (!result.ok) {
      assert.equal(result.error.kind, "validation");
      assert.equal(result.error.audience, "user");
      assert.equal(result.error.message.includes("xxxx"), false, "no message text in the error");
    }
  }
});

test("pure.chat.parseSend: a lower input limit is used, a higher one is ignored", async () => {
  assert.equal((await run({ inputLimit: 500 })).result.ok && true, true);
  const lower = await run({ inputLimit: 500 });
  assert.equal(lower.result.ok && lower.result.value.limit, 500);
  const higher = await run({ inputLimit: INPUT_LIMIT_TOKENS * 10 });
  assert.equal(higher.result.ok && higher.result.value.limit, INPUT_LIMIT_TOKENS);
  const equal = await run({ inputLimit: INPUT_LIMIT_TOKENS });
  assert.equal(equal.result.ok && equal.result.value.limit, INPUT_LIMIT_TOKENS);
  assert.equal((await run({ inputLimit: null })).result.ok && true, true);
});

test("pure.chat.parseSend: a limit that is not a positive whole number is a validation error", async () => {
  for (const inputLimit of [0, -5, 1.5]) {
    const { result } = await run({ inputLimit });
    assert.equal(!result.ok && result.error.kind, "validation", String(inputLimit));
  }
});

test("pure.chat.parseSend: settings passed by an app change the limit's ceiling", async () => {
  const { result } = await run({ settings: { inputLimit: 200, memory: "summary" }, inputLimit: 900 });
  assert.equal(result.ok && result.value.limit, 200);
  assert.equal(result.ok && result.value.settings.memory, "summary");
});

test("pure.chat.parseSend: an anonymous caller is unauthorized", async () => {
  const { result } = await run({}, true);
  assert.equal(!result.ok && result.error.kind, "unauthorized");
});
