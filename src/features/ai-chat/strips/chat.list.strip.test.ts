import assert from "node:assert/strict";
import { test } from "node:test";
import { runStrip } from "../../../lib/strip.ts";
import { chatStart } from "./chat.start.strip.ts";
import { chatList } from "./chat.list.strip.ts";
import { DATABASE_KINDS, makeTestPorts } from "../testing.ts";
import type { DatabaseKind } from "../testing.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`chat.list [db ${database}]: ${name}`, () => body(database));
}

matrix("shows what chat.start made, to its owner only", async (database) => {
  const { ports, principals, clock, cleanup } = await makeTestPorts({ database });
  try {
    const a = await runStrip(chatStart, ports, { principal: principals.ada, title: "One" });
    clock.advance(1000);
    const b = await runStrip(chatStart, ports, { principal: principals.ada, title: "Two" });
    await runStrip(chatStart, ports, { principal: principals.grace, title: "Grace's" });
    const r = await runStrip(chatList, ports, { principal: principals.ada });
    assert.equal(r.ok, true);
    if (!r.ok || !a.ok || !b.ok) return;
    assert.deepEqual(r.value.items.map((c) => c.id), [b.value.id, a.value.id]);
    assert.equal(JSON.stringify(r.value).includes("Grace"), false);
  } finally {
    cleanup();
  }
});

matrix("a page size outside 1 to 100, a bad cursor and a caller with no sign-in are toasts", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    const size = await runStrip(chatList, ports, { principal: principals.ada, limit: 101 });
    assert.equal(size.ok, false);
    if (!size.ok) assert.deepEqual(size.display, { type: "toast", message: "Choose a page size from 1 to 100." });
    const cursor = await runStrip(chatList, ports, { principal: principals.ada, cursor: "nonsense" });
    assert.equal(cursor.ok, false);
    if (!cursor.ok) assert.deepEqual(cursor.display, { type: "toast", message: "That page cursor is not valid." });
    const anon = await runStrip(chatList, ports, { principal: { kind: "anonymous", ip: "1.1.1.1" } });
    assert.equal(anon.ok, false);
  } finally {
    cleanup();
  }
});

test("chat.list: a title is not written to any log entry", async () => {
  const { ports, principals, logger } = await makeTestPorts();
  await runStrip(chatStart, ports, { principal: principals.ada, title: "SECRET-TITLE" });
  await runStrip(chatList, ports, { principal: principals.ada });
  assert.equal(JSON.stringify(logger.entries).includes("SECRET-TITLE"), false);
});
