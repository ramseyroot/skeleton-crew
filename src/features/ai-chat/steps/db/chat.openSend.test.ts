import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "../../../../lib/principal.ts";
import { loadRows } from "../../domain.ts";
import { DATABASE_KINDS, assistantMsg, makeTestPorts, seedConversation, testSettings, userMsg } from "../../testing.ts";
import type { DatabaseKind } from "../../testing.ts";
import { openSend } from "./chat.openSend.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`db.chat.openSend [db ${database}]: ${name}`, () => body(database));
}

const accountOf = (p: Principal): string => (p.kind === "anonymous" ? "" : p.accountId);
const send = (principal: Principal, conversationId: string, text = "hello", settings = testSettings()) => ({
  principal,
  conversationId,
  text,
  limit: settings.inputLimit,
  settings,
});

matrix("stores the user message after the others and returns every row", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", [userMsg("a"), assistantMsg("b")]);
    const r = await openSend.execute(send(t.principals.ada, "c1", "next"), { stripId: "s", ports: t.ports });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.value.rows.length, 3);
    assert.equal(r.value.usedToday, 2, "the seeded user row and the one sent now");
    const stored = r.value.rows.find((row) => row.seq === 3);
    assert.equal(stored?.role, "user");
    assert.deepEqual(JSON.parse(stored?.content ?? "{}"), { role: "user", parts: [{ kind: "text", text: "next" }] });
    const fromDb = await loadRows(t.ports.database.read("chat_messages"), "c1");
    assert.equal(fromDb.ok && fromDb.value.length, 3);
  } finally {
    t.cleanup();
  }
});

matrix("a stranger, an admin and a missing id get the same not_found, and nothing is stored", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", [userMsg("a")]);
    const answers = [];
    for (const [who, id] of [[t.principals.grace, "c1"], [t.principals.grace, "zzz"], [t.principals.root, "c1"]] as const) {
      const r = await openSend.execute(send(who, id), { stripId: "s", ports: t.ports });
      assert.equal(!r.ok && r.error.kind, "not_found");
      answers.push(!r.ok ? r.error.message : "");
    }
    assert.equal(new Set(answers).size, 1);
    const rows = await loadRows(t.ports.database.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 1);
  } finally {
    t.cleanup();
  }
});

matrix("the daily cap counts user, tool and summary rows, and the next one is rate_limited, retryable", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    const settings = testSettings({ dailyCap: 3 });
    // 1 user row + 1 summary row + 1 tool row = 3 today; the assistant row does not count.
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", [userMsg("a"), assistantMsg("b", [{ id: "x", name: "lookup", input: {} }]), { role: "tool", results: [{ callId: "x", name: "lookup", result: 1 }] }], [{ coversSeq: 1, text: "g" }]);
    const r = await openSend.execute(send(t.principals.ada, "c1", "more", settings), { stripId: "s", ports: t.ports });
    assert.equal(!r.ok && r.error.kind, "rate_limited");
    assert.equal(!r.ok && r.error.retryable, true);
    assert.equal(!r.ok && r.error.audience, "user");
    const rows = await loadRows(t.ports.database.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 4, "nothing was stored");
    const ok = await openSend.execute(send(t.principals.ada, "c1", "more", testSettings({ dailyCap: 4 })), { stripId: "s", ports: t.ports });
    assert.equal(ok.ok, true, "one below the cap is allowed");
  } finally {
    t.cleanup();
  }
});

matrix("another account's messages and another day do not count toward the cap", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    const settings = testSettings({ dailyCap: 2 });
    await seedConversation(t.ports, accountOf(t.principals.grace), "cg", [userMsg("a"), assistantMsg("b"), userMsg("c")]);
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", [userMsg("a")]);
    t.clock.advance(24 * 60 * 60 * 1000);
    const r = await openSend.execute(send(t.principals.ada, "c1", "again", settings), { stripId: "s", ports: t.ports });
    assert.equal(r.ok && r.value.usedToday, 1, "yesterday's row does not count");
  } finally {
    t.cleanup();
  }
});

matrix("a full conversation is a validation error that says to start a new one", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", [userMsg("a"), assistantMsg("b"), userMsg("c"), assistantMsg("d")]);
    const r = await openSend.execute(send(t.principals.ada, "c1", "x", testSettings({ maxRows: 4 })), { stripId: "s", ports: t.ports });
    assert.equal(!r.ok && r.error.kind, "validation");
    assert.equal(!r.ok && r.error.userMessage, "This conversation is full. Start a new one.");
    assert.equal((await openSend.execute(send(t.principals.ada, "c1", "x", testSettings({ maxRows: 5 })), { stripId: "s", ports: t.ports })).ok, true);
  } finally {
    t.cleanup();
  }
});

matrix("tool calls still waiting for results refuse a new message", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", [userMsg("a"), assistantMsg("", [{ id: "x", name: "lookup", input: {} }])]);
    const r = await openSend.execute(send(t.principals.ada, "c1"), { stripId: "s", ports: t.ports });
    assert.equal(!r.ok && r.error.kind, "validation");
    const rows = await loadRows(t.ports.database.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 2);
  } finally {
    t.cleanup();
  }
});

matrix("two sends at once: one stores its row, the other gets a retryable conflict, and a retry succeeds", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", [userMsg("a"), assistantMsg("b")]);
    const [a, b] = await Promise.all([
      openSend.execute(send(t.principals.ada, "c1", "first"), { stripId: "s1", ports: t.ports }),
      openSend.execute(send(t.principals.ada, "c1", "second"), { stripId: "s2", ports: t.ports }),
    ]);
    const failed = [a, b].filter((r) => !r.ok);
    assert.equal(failed.length, 1, "exactly one send lost the race");
    const loser = failed[0];
    assert.equal(loser && !loser.ok && loser.error.kind, "conflict");
    assert.equal(loser && !loser.ok && loser.error.retryable, true);
    const rows = await loadRows(t.ports.database.read("chat_messages"), "c1");
    assert.deepEqual(rows.ok && rows.value.map((r) => r.seq).sort(), [1, 2, 3]);
    const retry = await openSend.execute(send(t.principals.ada, "c1", "second"), { stripId: "s3", ports: t.ports });
    assert.equal(retry.ok && retry.value.rows.length, 4);
  } finally {
    t.cleanup();
  }
});

test("db.chat.openSend: an anonymous caller is unauthorized", async () => {
  const t = await makeTestPorts();
  await seedConversation(t.ports, accountOf(t.principals.ada), "c1", [userMsg("a")]);
  const r = await openSend.execute(send({ kind: "anonymous", ip: "1.1.1.1" }, "c1"), { stripId: "s", ports: t.ports });
  assert.equal(!r.ok && r.error.kind, "unauthorized");
});
