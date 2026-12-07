import assert from "node:assert/strict";
import { test } from "node:test";
import { runStrip } from "../../../lib/strip.ts";
import { DATABASE_KINDS, makeTestPorts } from "../testing.ts";
import type { DatabaseKind } from "../testing.ts";
import { chatStart } from "./chat.start.strip.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`chat.start [db ${database}]: ${name}`, () => body(database));
}

matrix("starts a conversation and returns its id", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    const r = await runStrip(chatStart, ports, { principal: principals.ada, title: "  Plans  " });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    const stored = await ports.database.read("conversations").get(r.value.id);
    assert.equal(stored.ok && stored.value?.title, "Plans");
  } finally {
    cleanup();
  }
});

matrix("two starts make two conversations", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    const a = await runStrip(chatStart, ports, { principal: principals.ada });
    const b = await runStrip(chatStart, ports, { principal: principals.ada });
    assert.equal(a.ok && b.ok && a.value.id !== b.value.id, true);
  } finally {
    cleanup();
  }
});

matrix("a title over 80 characters and a caller with no sign-in are toasts, and nothing is written", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    const long = await runStrip(chatStart, ports, { principal: principals.ada, title: "x".repeat(81) });
    assert.equal(long.ok, false);
    if (!long.ok) assert.deepEqual(long.display, { type: "toast", message: "Keep the title to 80 characters or fewer." });
    const anon = await runStrip(chatStart, ports, { principal: { kind: "anonymous", ip: "1.1.1.1" } });
    assert.equal(anon.ok, false);
    if (!anon.ok) assert.deepEqual(anon.display, { type: "toast", message: "You need to sign in, or send a valid API key." });
    const all = await ports.database.read("conversations").list();
    assert.equal(all.ok && all.value.items.length, 0);
  } finally {
    cleanup();
  }
});

test("chat.start: the title is not written to any log entry", async () => {
  const { ports, principals, logger } = await makeTestPorts();
  await runStrip(chatStart, ports, { principal: principals.ada, title: "SECRET-TITLE" });
  assert.ok(logger.entries.length > 0);
  assert.equal(JSON.stringify(logger.entries).includes("SECRET-TITLE"), false);
});
