import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "../../../../lib/principal.ts";
import { DATABASE_KINDS, makeTestPorts } from "../../testing.ts";
import type { DatabaseKind } from "../../testing.ts";
import { listChats } from "./chat.list.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`db.chat.list [db ${database}]: ${name}`, () => body(database));
}

const accountOf = (p: Principal): string => (p.kind === "anonymous" ? "" : p.accountId);
const page = (principal: Principal, extra: { cursor?: string | null; limit?: number } = {}) => ({
  principal,
  conversationId: null,
  cursor: extra.cursor ?? null,
  limit: extra.limit ?? 20,
  summaries: false,
});

type Ports = Awaited<ReturnType<typeof makeTestPorts>>;
async function make(t: Ports, accountId: string, id: string, title: string | null = null) {
  const c = await t.ports.database.write("conversations").create({ id, accountId, title });
  if (!c.ok) throw new Error("not created");
  t.clock.advance(1000);
}

matrix("lists only the caller's conversations, newest first", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await make(t, accountOf(t.principals.ada), "c1", "first");
    await make(t, accountOf(t.principals.grace), "cg", "not ada's");
    await make(t, accountOf(t.principals.ada), "c2", "second");
    await make(t, accountOf(t.principals.ada), "c3");
    const r = await listChats.execute(page(t.principals.ada), { stripId: "s", ports: t.ports });
    assert.deepEqual(r.ok && r.value.items.map((c) => c.id), ["c3", "c2", "c1"]);
    assert.deepEqual(r.ok && r.value.items.map((c) => c.title), [null, "second", "first"]);
    assert.equal(r.ok && r.value.nextCursor, null);
  } finally {
    t.cleanup();
  }
});

matrix("a conversation that was touched moves to the top", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await make(t, accountOf(t.principals.ada), "c1");
    await make(t, accountOf(t.principals.ada), "c2");
    await t.ports.database.write("conversations").update("c1", { accountId: accountOf(t.principals.ada) });
    const r = await listChats.execute(page(t.principals.ada), { stripId: "s", ports: t.ports });
    assert.deepEqual(r.ok && r.value.items.map((c) => c.id), ["c1", "c2"]);
  } finally {
    t.cleanup();
  }
});

matrix("pages by a cursor, with no repeat and no gap, even when a conversation is added between pages", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    for (const id of ["c1", "c2", "c3", "c4", "c5"]) await make(t, accountOf(t.principals.ada), id);
    const first = await listChats.execute(page(t.principals.ada, { limit: 2 }), { stripId: "s", ports: t.ports });
    assert.deepEqual(first.ok && first.value.items.map((c) => c.id), ["c5", "c4"]);
    assert.notEqual(first.ok && first.value.nextCursor, null);
    await make(t, accountOf(t.principals.ada), "c6");
    const second = await listChats.execute(page(t.principals.ada, { limit: 2, cursor: first.ok ? first.value.nextCursor : null }), { stripId: "s", ports: t.ports });
    assert.deepEqual(second.ok && second.value.items.map((c) => c.id), ["c3", "c2"]);
    const third = await listChats.execute(page(t.principals.ada, { limit: 2, cursor: second.ok ? second.value.nextCursor : null }), { stripId: "s", ports: t.ports });
    assert.deepEqual(third.ok && third.value.items.map((c) => c.id), ["c1"]);
    assert.equal(third.ok && third.value.nextCursor, null);
  } finally {
    t.cleanup();
  }
});

matrix("a bad cursor is a validation error", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    for (const cursor of ["nonsense", "|x", "x|"]) {
      const r = await listChats.execute(page(t.principals.ada, { cursor }), { stripId: "s", ports: t.ports });
      assert.equal(!r.ok && r.error.kind, "validation", cursor);
    }
  } finally {
    t.cleanup();
  }
});

test("db.chat.list: an account with no conversation gets an empty page, and an anonymous caller is unauthorized", async () => {
  const t = await makeTestPorts();
  const empty = await listChats.execute(page(t.principals.ada), { stripId: "s", ports: t.ports });
  assert.deepEqual(empty, { ok: true, value: { items: [], nextCursor: null } });
  const anon = await listChats.execute(page({ kind: "anonymous", ip: "1.1.1.1" }), { stripId: "s", ports: t.ports });
  assert.equal(!anon.ok && anon.error.kind, "unauthorized");
});
