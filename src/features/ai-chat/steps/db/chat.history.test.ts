import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "../../../../lib/principal.ts";
import { messageText } from "../../pure.ts";
import { DATABASE_KINDS, assistantMsg, makeTestPorts, seedConversation, userMsg } from "../../testing.ts";
import type { DatabaseKind } from "../../testing.ts";
import { historyChat } from "./chat.history.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`db.chat.history [db ${database}]: ${name}`, () => body(database));
}

const accountOf = (p: Principal): string => (p.kind === "anonymous" ? "" : p.accountId);
const ask = (principal: Principal, conversationId: string | null, extra: { cursor?: string | null; limit?: number; summaries?: boolean } = {}) => ({
  principal,
  conversationId,
  cursor: extra.cursor ?? null,
  limit: extra.limit ?? 20,
  summaries: extra.summaries ?? false,
});

const chat = [userMsg("one"), assistantMsg("two"), userMsg("three"), assistantMsg("four"), userMsg("five")];

matrix("returns the messages in order to the owner", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", chat);
    const r = await historyChat.execute(ask(t.principals.ada, "c1"), { stripId: "s", ports: t.ports });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.deepEqual(r.value.items.map((i) => (i.kind === "message" ? messageText(i.message) : "")), ["one", "two", "three", "four", "five"]);
    assert.deepEqual(r.value.items.map((i) => (i.kind === "message" ? i.seq : -1)), [1, 2, 3, 4, 5]);
    assert.equal(r.value.nextCursor, null);
  } finally {
    t.cleanup();
  }
});

matrix("a stranger and a missing id get the same not_found", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", chat);
    const stranger = await historyChat.execute(ask(t.principals.grace, "c1"), { stripId: "s", ports: t.ports });
    const missing = await historyChat.execute(ask(t.principals.grace, "nope"), { stripId: "s", ports: t.ports });
    const admin = await historyChat.execute(ask(t.principals.root, "c1"), { stripId: "s", ports: t.ports });
    for (const r of [stranger, missing, admin]) assert.equal(!r.ok && r.error.kind, "not_found");
    assert.equal(!stranger.ok && !missing.ok && stranger.error.message === missing.error.message, true);
  } finally {
    t.cleanup();
  }
});

matrix("summaries are hidden unless asked for, and then sit after the last message they cover", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", chat, [{ coversSeq: 2, text: "gist of one and two" }]);
    const hidden = await historyChat.execute(ask(t.principals.ada, "c1"), { stripId: "s", ports: t.ports });
    assert.equal(hidden.ok && hidden.value.items.every((i) => i.kind === "message"), true);
    assert.equal(hidden.ok && hidden.value.items.length, 5);
    const shown = await historyChat.execute(ask(t.principals.ada, "c1", { summaries: true }), { stripId: "s", ports: t.ports });
    assert.deepEqual(shown.ok && shown.value.items.map((i) => i.kind), ["message", "message", "summary", "message", "message", "message"]);
    const summary = shown.ok ? shown.value.items[2] : undefined;
    assert.deepEqual(summary && summary.kind === "summary" && [summary.coversSeq, summary.text], [2, "gist of one and two"]);
  } finally {
    t.cleanup();
  }
});

matrix("pages by a cursor, with summaries in the pages too", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", chat, [{ coversSeq: 2, text: "gist" }]);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const r = await historyChat.execute(ask(t.principals.ada, "c1", { cursor, limit: 2, summaries: true }), { stripId: "s", ports: t.ports });
      assert.equal(r.ok, true);
      if (!r.ok) return;
      seen.push(...r.value.items.map((it) => (it.kind === "message" ? String(it.seq) : "s")));
      cursor = r.value.nextCursor;
      if (cursor === null) break;
    }
    assert.deepEqual(seen, ["1", "2", "s", "3", "4", "5"]);
  } finally {
    t.cleanup();
  }
});

matrix("a bad cursor and a missing conversation id are validation errors", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", chat);
    const bad = await historyChat.execute(ask(t.principals.ada, "c1", { cursor: "abc" }), { stripId: "s", ports: t.ports });
    assert.equal(!bad.ok && bad.error.kind, "validation");
    const none = await historyChat.execute(ask(t.principals.ada, null), { stripId: "s", ports: t.ports });
    assert.equal(!none.ok && none.error.kind, "validation");
  } finally {
    t.cleanup();
  }
});

test("db.chat.history: an anonymous caller is unauthorized, and an empty conversation has an empty page", async () => {
  const t = await makeTestPorts();
  await seedConversation(t.ports, accountOf(t.principals.ada), "c1", []);
  const anon = await historyChat.execute(ask({ kind: "anonymous", ip: "1.1.1.1" }, "c1"), { stripId: "s", ports: t.ports });
  assert.equal(!anon.ok && anon.error.kind, "unauthorized");
  const empty = await historyChat.execute(ask(t.principals.ada, "c1"), { stripId: "s", ports: t.ports });
  assert.deepEqual(empty, { ok: true, value: { items: [], nextCursor: null } });
});
