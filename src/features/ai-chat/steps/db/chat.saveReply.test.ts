import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "../../../../lib/principal.ts";
import { loadRows, parseMessage } from "../../domain.ts";
import { DATABASE_KINDS, makeTestPorts } from "../../testing.ts";
import type { DatabaseKind } from "../../testing.ts";
import { saveReply } from "./chat.saveReply.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`db.chat.saveReply [db ${database}]: ${name}`, () => body(database));
}

const usage = { inputTokens: 10, outputTokens: 5 };
const reply = (principal: Principal, text: string, toolCalls: { id: string; name: string; input: unknown }[] = []) => ({
  principal,
  conversationId: "c1",
  text,
  toolCalls,
  model: "canned-1",
  usage,
});

async function conversation(ports: Awaited<ReturnType<typeof makeTestPorts>>["ports"], accountId: string) {
  const c = await ports.database.write("conversations").create({ id: "c1", accountId, title: null });
  if (!c.ok) throw new Error("conversation not created");
  return c.value;
}

const accountOf = (p: Principal): string => (p.kind === "anonymous" ? "" : p.accountId);

matrix("the assistant message is stored as the port returned it, and the turn is returned", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    await conversation(ports, accountOf(principals.ada));
    const r = await saveReply.execute(reply(principals.ada, "Hello"), { stripId: "s", ports });
    assert.deepEqual(r.ok && r.value, { text: "Hello", pending: [], model: "canned-1", usage });
    const rows = await loadRows(ports.database.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 1);
    if (!rows.ok) return;
    assert.equal(rows.value[0]?.role, "assistant");
    assert.equal(rows.value[0]?.seq, 1);
    assert.deepEqual(parseMessage(rows.value[0]?.content ?? ""), { role: "assistant", parts: [{ kind: "text", text: "Hello" }] });
  } finally {
    cleanup();
  }
});

matrix("tool calls are stored with the message and returned as pending", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    await conversation(ports, accountOf(principals.ada));
    const calls = [{ id: "c9", name: "lookup", input: { q: "x" } }];
    const r = await saveReply.execute(reply(principals.ada, "", calls), { stripId: "s", ports });
    assert.deepEqual(r.ok && r.value.pending, calls);
    const rows = await loadRows(ports.database.read("chat_messages"), "c1");
    assert.deepEqual(rows.ok && parseMessage(rows.value[0]?.content ?? ""), { role: "assistant", parts: [], toolCalls: calls });
  } finally {
    cleanup();
  }
});

matrix("the order number follows the stored messages, and the conversation is touched", async (database) => {
  const { ports, principals, clock, cleanup } = await makeTestPorts({ database });
  try {
    const c = await conversation(ports, accountOf(principals.ada));
    await ports.database.write("chat_messages").create({
      id: "m1", conversationId: "c1", accountId: accountOf(principals.ada), seq: 4, slot: "c1:000004", kind: "message", role: "user", content: "{}", dayKey: "x",
    });
    clock.advance(60_000);
    await saveReply.execute(reply(principals.ada, "Hi"), { stripId: "s", ports });
    const rows = await loadRows(ports.database.read("chat_messages"), "c1");
    assert.deepEqual(rows.ok && rows.value.map((r) => r.seq).sort(), [4, 5]);
    const after = await ports.database.read("conversations").get("c1");
    assert.ok(after.ok && after.value && after.value.updatedAt > c.updatedAt, "updatedAt moved");
  } finally {
    cleanup();
  }
});

matrix("two replies at once get two different order numbers: the one that collides reads again", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    await conversation(ports, accountOf(principals.ada));
    const [a, b] = await Promise.all([
      saveReply.execute(reply(principals.ada, "one"), { stripId: "s1", ports }),
      saveReply.execute(reply(principals.ada, "two"), { stripId: "s2", ports }),
    ]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    const rows = await loadRows(ports.database.read("chat_messages"), "c1");
    assert.deepEqual(rows.ok && rows.value.map((r) => r.seq).sort(), [1, 2]);
  } finally {
    cleanup();
  }
});

test("db.chat.saveReply: a request with no sign-in is unauthorized and writes nothing", async () => {
  const { ports } = await makeTestPorts();
  const r = await saveReply.execute(reply({ kind: "anonymous", ip: "1.1.1.1" }, "x"), { stripId: "s", ports });
  assert.equal(!r.ok && r.error.kind, "unauthorized");
  const rows = await loadRows(ports.database.read("chat_messages"), "c1");
  assert.equal(rows.ok && rows.value.length, 0);
});
