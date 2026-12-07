import assert from "node:assert/strict";
import { test } from "node:test";
import { DATABASE_KINDS, makeTestPorts } from "../../testing.ts";
import type { DatabaseKind } from "../../testing.ts";
import { startChat } from "./chat.start.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`db.chat.start [db ${database}]: ${name}`, () => body(database));
}

matrix("creates a conversation that belongs to the signed-in account, with the title", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    const r = await startChat.execute({ principal: principals.ada, title: "Trip" }, { stripId: "s", ports });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    const stored = await ports.database.read("conversations").get(r.value.id);
    assert.equal(stored.ok && stored.value?.accountId, principals.ada.kind === "user" ? principals.ada.accountId : "");
    assert.equal(stored.ok && stored.value?.title, "Trip");
  } finally {
    cleanup();
  }
});

matrix("a conversation with no title stores none", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    const r = await startChat.execute({ principal: principals.ada, title: null }, { stripId: "s", ports });
    const stored = r.ok ? await ports.database.read("conversations").get(r.value.id) : null;
    assert.equal(stored?.ok && stored.value?.title, null);
  } finally {
    cleanup();
  }
});

test("db.chat.start: an anonymous caller is unauthorized and nothing is written", async () => {
  const { ports } = await makeTestPorts();
  const r = await startChat.execute({ principal: { kind: "anonymous", ip: "1.1.1.1" }, title: null }, { stripId: "s", ports });
  assert.equal(!r.ok && r.error.kind, "unauthorized");
  const all = await ports.database.read("conversations").list();
  assert.equal(all.ok && all.value.items.length, 0);
});
