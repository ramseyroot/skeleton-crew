import assert from "node:assert/strict";
import { test } from "node:test";
import { DATABASE_KINDS, makeTestPorts } from "./testing.ts";
import type { DatabaseKind } from "./testing.ts";
import { MessageSchema, loadOwned, loadRows, parseMessage, parseSummary } from "./domain.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`ai-chat domain [db ${database}]: ${name}`, () => body(database));
}

const where = { step: "db.chat.test", stripId: "s1" };

async function made(ports: Awaited<ReturnType<typeof makeTestPorts>>["ports"], accountId: string) {
  const c = await ports.database.write("conversations").create({ id: ports.ids.next(), accountId, title: null });
  if (!c.ok) throw new Error("conversation not created");
  return c.value;
}

matrix("loadOwned answers the same not_found for a missing and a foreign conversation", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    const ada = principals.ada.kind === "user" ? principals.ada.accountId : "";
    const grace = principals.grace.kind === "user" ? principals.grace.accountId : "";
    const c = await made(ports, ada);
    const reader = ports.database.read("conversations");
    const own = await loadOwned(reader, ada, c.id, where);
    assert.equal(own.ok && own.value.id, c.id);
    const foreign = await loadOwned(reader, grace, c.id, where);
    const missing = await loadOwned(reader, grace, "no-such-id", where);
    assert.equal(foreign.ok, false);
    assert.equal(missing.ok, false);
    if (!foreign.ok && !missing.ok) {
      assert.equal(foreign.error.kind, "not_found");
      assert.equal(missing.error.kind, "not_found");
      assert.equal(foreign.error.message, missing.error.message);
      assert.equal(foreign.error.userMessage, missing.error.userMessage);
    }
  } finally {
    cleanup();
  }
});

matrix("an admin does not read another account's conversation through the owner check", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    const ada = principals.ada.kind === "user" ? principals.ada.accountId : "";
    const root = principals.root.kind === "user" ? principals.root.accountId : "";
    const c = await made(ports, ada);
    const r = await loadOwned(ports.database.read("conversations"), root, c.id, where);
    assert.equal(r.ok, false);
  } finally {
    cleanup();
  }
});

matrix("the unique slot refuses a second row at the same place", async (database) => {
  const { ports, cleanup } = await makeTestPorts({ database });
  try {
    const row = (id: string) => ({ id, conversationId: "c1", accountId: "a1", seq: 1, slot: "c1:000001", kind: "message", role: "user", content: "{}", dayKey: "a1:2026-11-23" });
    const first = await ports.database.write("chat_messages").create(row("m1"));
    const second = await ports.database.write("chat_messages").create(row("m2"));
    assert.equal(first.ok, true);
    assert.equal(!second.ok && second.error.kind, "conflict");
  } finally {
    cleanup();
  }
});

matrix("loadRows returns every row of one conversation and no other", async (database) => {
  const { ports, cleanup } = await makeTestPorts({ database });
  try {
    const w = ports.database.write("chat_messages");
    const base = { accountId: "a1", kind: "message", role: "user", content: "{}", dayKey: "a1:2026-11-23" };
    await w.create({ ...base, id: "m1", conversationId: "c1", seq: 1, slot: "c1:000001" });
    await w.create({ ...base, id: "m2", conversationId: "c1", seq: 2, slot: "c1:000002" });
    await w.create({ ...base, id: "m3", conversationId: "c2", seq: 1, slot: "c2:000001" });
    const rows = await loadRows(ports.database.read("chat_messages"), "c1");
    assert.deepEqual(rows.ok && rows.value.map((r) => r.id).sort(), ["m1", "m2"]);
  } finally {
    cleanup();
  }
});

test("parseMessage and parseSummary read what was stored, and refuse anything else", () => {
  const message = { role: "user", parts: [{ kind: "text", text: "hi" }] };
  assert.deepEqual(parseMessage(JSON.stringify(message)), message);
  assert.equal(parseMessage("not json"), null);
  assert.equal(parseMessage(JSON.stringify({ role: "system", parts: [] })), null);
  assert.deepEqual(parseSummary(JSON.stringify({ text: "t", coversSeq: 3 })), { text: "t", coversSeq: 3 });
  assert.equal(parseSummary(JSON.stringify({ text: "t" })), null);
});

test("MessageSchema accepts an assistant turn with only tool calls, and refuses an image part", () => {
  assert.equal(MessageSchema.safeParse({ role: "assistant", parts: [], toolCalls: [{ id: "c1", name: "lookup", input: {} }] }).success, true);
  assert.equal(MessageSchema.safeParse({ role: "user", parts: [{ kind: "image", mimeType: "image/png" }] }).success, false);
});
