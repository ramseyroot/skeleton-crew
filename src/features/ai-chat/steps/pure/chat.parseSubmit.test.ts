import assert from "node:assert/strict";
import { test } from "node:test";
import { INPUT_LIMIT_TOKENS } from "../../settings.ts";
import { makeTestPorts } from "../../testing.ts";
import { parseSubmit } from "./chat.parseSubmit.ts";

const ok1 = { callId: "c1", name: "lookup", result: { sunny: true } };

async function run(extra: Record<string, unknown>, anonymous = false) {
  const { ports, principals } = await makeTestPorts();
  const principal = anonymous ? { kind: "anonymous" as const, ip: "1.1.1.1" } : principals.ada;
  return await parseSubmit.execute({ principal, conversationId: "c1", results: [ok1], ...extra } as never, { stripId: "s", ports });
}

test("pure.chat.parseSubmit: one result passes, with the default limit", async () => {
  const r = await run({});
  assert.equal(r.ok && r.value.results.length, 1);
  assert.equal(r.ok && r.value.limit, INPUT_LIMIT_TOKENS);
});

test("pure.chat.parseSubmit: no result, a repeated call id and a result that is not JSON data are validation errors", async () => {
  const none = await run({ results: [] });
  assert.equal(!none.ok && none.error.kind, "validation");
  const twice = await run({ results: [ok1, { ...ok1, name: "other" }] });
  assert.equal(!twice.ok && twice.error.kind, "validation");
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const notJson = await run({ results: [{ ...ok1, result: cyclic }] });
  assert.equal(!notJson.ok && notJson.error.kind, "validation");
  const missing = await run({ results: [{ callId: "c1", name: "lookup" }] });
  assert.equal(!missing.ok && missing.error.kind, "validation", "a missing result is undefined, which is not JSON data");
});

test("pure.chat.parseSubmit: a result of 50 KB is allowed and a larger one is not, and the error holds no result text", async () => {
  const allowed = await run({ results: [{ ...ok1, result: "x".repeat(50 * 1024 - 2) }] });
  assert.equal(allowed.ok, true);
  const big = await run({ results: [{ ...ok1, result: "SECRET".padEnd(50 * 1024 + 10, "x") }] });
  assert.equal(!big.ok && big.error.kind, "validation");
  assert.equal(JSON.stringify(!big.ok ? big.error : {}).includes("SECRET"), false);
});

test("pure.chat.parseSubmit: the input limit follows the rules of a send", async () => {
  const lower = await run({ inputLimit: 300 });
  assert.equal(lower.ok && lower.value.limit, 300);
  const higher = await run({ inputLimit: INPUT_LIMIT_TOKENS * 3 });
  assert.equal(higher.ok && higher.value.limit, INPUT_LIMIT_TOKENS);
  for (const inputLimit of [0, 2.5, -1]) assert.equal((await run({ inputLimit })).ok, false, String(inputLimit));
});

test("pure.chat.parseSubmit: an anonymous caller is unauthorized", async () => {
  const r = await run({}, true);
  assert.equal(!r.ok && r.error.kind, "unauthorized");
});
