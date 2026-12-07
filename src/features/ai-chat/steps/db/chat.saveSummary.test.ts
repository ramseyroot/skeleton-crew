import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "../../../../lib/principal.ts";
import { loadRows, parseSummary } from "../../domain.ts";
import { SYSTEM_PROMPT } from "../../settings.ts";
import { DATABASE_KINDS, makeTestPorts, testSettings, userMsg } from "../../testing.ts";
import type { DatabaseKind } from "../../testing.ts";
import { saveSummary } from "./chat.saveSummary.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`db.chat.saveSummary [db ${database}]: ${name}`, () => body(database));
}

function input(principal: Principal, summary: { text: string; upToSeq: number } | null) {
  return {
    principal,
    conversationId: "c1",
    limit: 6000,
    settings: testSettings({ memory: "summary" }),
    system: SYSTEM_PROMPT,
    messages: [userMsg("hi")],
    windowMessages: [userMsg("hi")],
    due: summary === null ? null : { older: [userMsg("old")], keep: [userMsg("hi")], previousSummary: null, upToSeq: summary.upToSeq },
    summary,
    failedKind: null,
  };
}

matrix("a new summary is stored as a summary row with its place, its day and the last message it covers", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    const r = await saveSummary.execute(input(principals.ada, { text: "the gist", upToSeq: 6 }), { stripId: "s", ports });
    assert.equal(r.ok && r.value.summary?.text, "the gist");
    const rows = await ports.database.read("chat_messages").findBy("conversationId", "c1");
    assert.equal(rows.ok && rows.value.length, 1);
    if (!rows.ok) return;
    const row = rows.value[0];
    assert.equal(row?.kind, "summary");
    assert.equal(row?.role, "summary");
    assert.equal(row?.seq, 0);
    assert.equal(row?.slot, "c1:s000006");
    assert.equal(String(row?.dayKey).endsWith(":2026-11-23"), true);
    assert.deepEqual(parseSummary(String(row?.content)), { text: "the gist", coversSeq: 6 });
  } finally {
    cleanup();
  }
});

matrix("no summary: nothing is written and the input passes on", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    const i = input(principals.ada, null);
    const r = await saveSummary.execute(i, { stripId: "s", ports });
    assert.deepEqual(r.ok && r.value, i);
    const rows = await loadRows(ports.database.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 0);
  } finally {
    cleanup();
  }
});

matrix("a summary at a taken place is a conflict that is not an error: no new row, no summary, the kind is kept", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    const first = await saveSummary.execute(input(principals.ada, { text: "first", upToSeq: 6 }), { stripId: "s", ports });
    const second = await saveSummary.execute(input(principals.ada, { text: "second", upToSeq: 6 }), { stripId: "s", ports });
    assert.equal(first.ok && first.value.summary?.text, "first");
    assert.equal(second.ok, true);
    assert.equal(second.ok && second.value.summary, null);
    assert.equal(second.ok && second.value.failedKind, "conflict");
    const rows = await loadRows(ports.database.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 1);
    assert.deepEqual(rows.ok && parseSummary(rows.value[0]?.content ?? ""), { text: "first", coversSeq: 6 });
  } finally {
    cleanup();
  }
});

matrix("a rolling summary is a second row, and the first stays", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    await saveSummary.execute(input(principals.ada, { text: "first", upToSeq: 4 }), { stripId: "s", ports });
    await saveSummary.execute(input(principals.ada, { text: "second", upToSeq: 10 }), { stripId: "s", ports });
    const rows = await loadRows(ports.database.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 2);
  } finally {
    cleanup();
  }
});

test("db.chat.saveSummary: a request with no sign-in is unauthorized and writes nothing", async () => {
  const { ports } = await makeTestPorts();
  const r = await saveSummary.execute(input({ kind: "anonymous", ip: "1.1.1.1" }, { text: "x", upToSeq: 1 }), { stripId: "s", ports });
  assert.equal(!r.ok && r.error.kind, "unauthorized");
  const rows = await loadRows(ports.database.read("chat_messages"), "c1");
  assert.equal(rows.ok && rows.value.length, 0);
});
