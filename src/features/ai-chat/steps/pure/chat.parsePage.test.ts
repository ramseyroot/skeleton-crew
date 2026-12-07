import assert from "node:assert/strict";
import { test } from "node:test";
import { makeTestPorts } from "../../testing.ts";
import { parsePage } from "./chat.parsePage.ts";

async function run(extra: Record<string, unknown>, anonymous = false) {
  const { ports, principals } = await makeTestPorts();
  const principal = anonymous ? { kind: "anonymous" as const, ip: "1.1.1.1" } : principals.ada;
  return { principal, result: await parsePage.execute({ principal, ...extra } as never, { stripId: "s", ports }) };
}

test("pure.chat.parsePage: the limit defaults to 20, and the cursor and the conversation default to none", async () => {
  const { principal, result } = await run({});
  assert.deepEqual(result, { ok: true, value: { principal, conversationId: null, cursor: null, limit: 20, summaries: false } });
});

test("pure.chat.parsePage: the limits 1 and 100 are inclusive", async () => {
  for (const limit of [1, 100]) assert.equal((await run({ limit })).result.ok, true, String(limit));
});

test("pure.chat.parsePage: 0, 101, a fraction and a negative limit are validation errors with a user message", async () => {
  for (const limit of [0, 101, 2.5, -1]) {
    const { result } = await run({ limit });
    assert.equal(result.ok, false, String(limit));
    if (!result.ok) {
      assert.equal(result.error.kind, "validation");
      assert.equal(result.error.audience, "user");
    }
  }
});

test("pure.chat.parsePage: the conversation id, the cursor and the summaries flag pass on, and an empty cursor is none", async () => {
  const { result } = await run({ conversationId: "c1", cursor: "12", limit: 5, summaries: true });
  assert.equal(result.ok && result.value.conversationId, "c1");
  assert.equal(result.ok && result.value.cursor, "12");
  assert.equal(result.ok && result.value.summaries, true);
  assert.equal((await run({ cursor: "" })).result.ok && true, true);
  const empty = await run({ cursor: "" });
  assert.equal(empty.result.ok && empty.result.value.cursor, null);
});

test("pure.chat.parsePage: an anonymous caller is unauthorized", async () => {
  const { result } = await run({}, true);
  assert.equal(!result.ok && result.error.kind, "unauthorized");
});
