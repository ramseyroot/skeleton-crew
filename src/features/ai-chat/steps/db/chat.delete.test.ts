import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "../../../../lib/principal.ts";
import { err, makeError } from "../../../../lib/result.ts";
import { loadRows } from "../../domain.ts";
import { DATABASE_KINDS, assistantMsg, makeTestPorts, seedConversation, userMsg } from "../../testing.ts";
import type { DatabaseKind } from "../../testing.ts";
import { deleteChat } from "./chat.delete.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`db.chat.delete [db ${database}]: ${name}`, () => body(database));
}

const accountOf = (p: Principal): string => (p.kind === "anonymous" ? "" : p.accountId);
const chat = [userMsg("one"), assistantMsg("two"), userMsg("three")];

matrix("removes the conversation, its messages and its summaries, and leaves another conversation alone", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", chat, [{ coversSeq: 2, text: "gist" }]);
    await seedConversation(t.ports, accountOf(t.principals.ada), "c2", chat);
    const r = await deleteChat.execute({ principal: t.principals.ada, conversationId: "c1" }, { stripId: "s", ports: t.ports });
    assert.deepEqual(r, { ok: true, value: { deleted: true } });
    const gone = await t.ports.database.read("conversations").get("c1");
    assert.equal(gone.ok && gone.value, null);
    const rows1 = await loadRows(t.ports.database.read("chat_messages"), "c1");
    assert.equal(rows1.ok && rows1.value.length, 0);
    const rows2 = await loadRows(t.ports.database.read("chat_messages"), "c2");
    assert.equal(rows2.ok && rows2.value.length, 3);
    const kept = await t.ports.database.read("conversations").get("c2");
    assert.notEqual(kept.ok && kept.value, null);
  } finally {
    t.cleanup();
  }
});

matrix("a stranger and a missing id get the same not_found, and nothing is removed", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", chat);
    for (const [who, id] of [[t.principals.grace, "c1"], [t.principals.grace, "nope"], [t.principals.root, "c1"]] as const) {
      const r = await deleteChat.execute({ principal: who, conversationId: id }, { stripId: "s", ports: t.ports });
      assert.equal(!r.ok && r.error.kind, "not_found");
    }
    const rows = await loadRows(t.ports.database.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 3);
  } finally {
    t.cleanup();
  }
});

matrix("a second delete answers not_found", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", chat);
    await deleteChat.execute({ principal: t.principals.ada, conversationId: "c1" }, { stripId: "s", ports: t.ports });
    const again = await deleteChat.execute({ principal: t.principals.ada, conversationId: "c1" }, { stripId: "s", ports: t.ports });
    assert.equal(!again.ok && again.error.kind, "not_found");
  } finally {
    t.cleanup();
  }
});

matrix("when the atomic write fails, nothing is removed and the error is returned", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", chat, [{ coversSeq: 2, text: "gist" }]);
    const real = t.ports.database;
    t.ports.database = {
      name: real.name,
      read: (c) => real.read(c),
      write: (c) => real.write(c),
      health: () => real.health(),
      migrate: (d) => real.migrate(d),
      batch: async () => err(makeError("network", "database", "", "the store went away", { retryable: true })),
    };
    const r = await deleteChat.execute({ principal: t.principals.ada, conversationId: "c1" }, { stripId: "s", ports: t.ports });
    assert.equal(!r.ok && r.error.kind, "network");
    t.ports.database = real;
    const rows = await loadRows(real.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 4);
    const conv = await real.read("conversations").get("c1");
    assert.notEqual(conv.ok && conv.value, null);
  } finally {
    t.cleanup();
  }
});

matrix("a batch that cannot finish applies nothing: a row removed by someone else makes the whole delete fail", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", chat);
    const real = t.ports.database;
    // The row list is read, then one row is removed by another writer before the batch runs.
    t.ports.database = {
      name: real.name,
      read: (c) => real.read(c),
      write: (c) => real.write(c),
      health: () => real.health(),
      migrate: (d) => real.migrate(d),
      batch: async (ops) => {
        await real.write("chat_messages").delete("c1-row-2");
        return real.batch(ops);
      },
    };
    const r = await deleteChat.execute({ principal: t.principals.ada, conversationId: "c1" }, { stripId: "s", ports: t.ports });
    assert.equal(r.ok, false);
    const rows = await loadRows(real.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 2, "only the row the other writer removed is gone");
    const conv = await real.read("conversations").get("c1");
    assert.notEqual(conv.ok && conv.value, null);
  } finally {
    t.cleanup();
  }
});

test("db.chat.delete: an anonymous caller is unauthorized", async () => {
  const t = await makeTestPorts();
  await seedConversation(t.ports, accountOf(t.principals.ada), "c1", chat);
  const r = await deleteChat.execute({ principal: { kind: "anonymous", ip: "1.1.1.1" }, conversationId: "c1" }, { stripId: "s", ports: t.ports });
  assert.equal(!r.ok && r.error.kind, "unauthorized");
});
