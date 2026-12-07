import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "../../../../lib/principal.ts";
import { loadRows } from "../../domain.ts";
import type { ChatMessage } from "../../domain.ts";
import { DATABASE_KINDS, assistantMsg, makeTestPorts, seedConversation, testSettings, toolMsg, userMsg } from "../../testing.ts";
import type { DatabaseKind } from "../../testing.ts";
import { openSubmit } from "./chat.openSubmit.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`db.chat.openSubmit [db ${database}]: ${name}`, () => body(database));
}

const accountOf = (p: Principal): string => (p.kind === "anonymous" ? "" : p.accountId);
const calls = [{ id: "c1", name: "lookup", input: { q: "x" } }, { id: "c2", name: "other", input: {} }];
const waiting: ChatMessage[] = [userMsg("ask"), assistantMsg("", calls)];
const answers = [{ callId: "c1", name: "lookup", result: { a: 1 } }, { callId: "c2", name: "other", result: "fine" }];

const submit = (principal: Principal, results: { callId: string; name: string; result: unknown; isError?: boolean }[], settings = testSettings(), id = "c1") => ({
  principal,
  conversationId: id,
  results,
  limit: settings.inputLimit,
  settings,
});

matrix("stores one tool message that answers the waiting calls, and returns every row", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", waiting);
    const r = await openSubmit.execute(submit(t.principals.ada, answers), { stripId: "s", ports: t.ports });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.value.rows.length, 3);
    const stored = r.value.rows.find((row) => row.seq === 3);
    assert.equal(stored?.role, "tool");
    assert.deepEqual(JSON.parse(stored?.content ?? "{}"), { role: "tool", results: answers });
  } finally {
    t.cleanup();
  }
});

matrix("results that do not match the waiting calls store nothing", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", waiting);
    const wrong = [
      [answers[0]],
      [answers[0], { callId: "c3", name: "other", result: 1 }],
      [answers[0], { callId: "c2", name: "wrong-name", result: 1 }],
      [...answers, { callId: "c3", name: "extra", result: 1 }],
    ];
    for (const results of wrong) {
      const r = await openSubmit.execute(submit(t.principals.ada, results as never), { stripId: "s", ports: t.ports });
      assert.equal(!r.ok && r.error.kind, "validation");
    }
    const rows = await loadRows(t.ports.database.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 2);
  } finally {
    t.cleanup();
  }
});

matrix("nothing waiting: results are refused", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", [userMsg("a"), assistantMsg("plain reply")]);
    const r = await openSubmit.execute(submit(t.principals.ada, answers), { stripId: "s", ports: t.ports });
    assert.equal(!r.ok && r.error.kind, "validation");
    const again = await openSubmit.execute(submit(t.principals.ada, answers, testSettings(), "c1"), { stripId: "s", ports: t.ports });
    assert.equal(again.ok, false);
  } finally {
    t.cleanup();
  }
});

matrix("results already submitted cannot be submitted twice", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", waiting);
    assert.equal((await openSubmit.execute(submit(t.principals.ada, answers), { stripId: "s", ports: t.ports })).ok, true);
    const second = await openSubmit.execute(submit(t.principals.ada, answers), { stripId: "s", ports: t.ports });
    assert.equal(!second.ok && second.error.kind, "validation");
  } finally {
    t.cleanup();
  }
});

matrix("the 5th round is allowed and the 6th is a validation error", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    const round = (n: number): ChatMessage[] => [assistantMsg("", [{ id: `r${n}`, name: "lookup", input: {} }]), toolMsg(`r${n}`, n)];
    const fourRounds = [userMsg("ask"), ...round(1).concat(round(2), round(3), round(4)), assistantMsg("", [{ id: "r5", name: "lookup", input: {} }])];
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", fourRounds);
    const fifth = await openSubmit.execute(submit(t.principals.ada, [{ callId: "r5", name: "lookup", result: 5 }]), { stripId: "s", ports: t.ports });
    assert.equal(fifth.ok, true, "the fifth round of results");

    const fiveRounds = [userMsg("ask"), ...round(1).concat(round(2), round(3), round(4), round(5)), assistantMsg("", [{ id: "r6", name: "lookup", input: {} }])];
    await seedConversation(t.ports, accountOf(t.principals.ada), "c2", fiveRounds);
    const sixth = await openSubmit.execute(submit(t.principals.ada, [{ callId: "r6", name: "lookup", result: 6 }], testSettings(), "c2"), { stripId: "s", ports: t.ports });
    assert.equal(!sixth.ok && sixth.error.kind, "validation");
    const rows = await loadRows(t.ports.database.read("chat_messages"), "c2");
    assert.equal(rows.ok && rows.value.length, fiveRounds.length);
  } finally {
    t.cleanup();
  }
});

matrix("a new user message starts the count again", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    const round = (n: number): ChatMessage[] => [assistantMsg("", [{ id: `r${n}`, name: "lookup", input: {} }]), toolMsg(`r${n}`, n)];
    const history = [userMsg("ask"), ...round(1).concat(round(2), round(3), round(4), round(5)), assistantMsg("done"), userMsg("again"), assistantMsg("", [{ id: "n1", name: "lookup", input: {} }])];
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", history);
    const r = await openSubmit.execute(submit(t.principals.ada, [{ callId: "n1", name: "lookup", result: 1 }]), { stripId: "s", ports: t.ports });
    assert.equal(r.ok, true);
  } finally {
    t.cleanup();
  }
});

matrix("a stranger and a missing id get the same not_found", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", waiting);
    for (const [who, id] of [[t.principals.grace, "c1"], [t.principals.grace, "nope"], [t.principals.root, "c1"]] as const) {
      const r = await openSubmit.execute(submit(who, answers, testSettings(), id), { stripId: "s", ports: t.ports });
      assert.equal(!r.ok && r.error.kind, "not_found");
    }
  } finally {
    t.cleanup();
  }
});

matrix("the daily cap counts the tool message, and a submit over the cap is rate_limited", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", waiting);
    const r = await openSubmit.execute(submit(t.principals.ada, answers, testSettings({ dailyCap: 1 })), { stripId: "s", ports: t.ports });
    assert.equal(!r.ok && r.error.kind, "rate_limited");
    const ok = await openSubmit.execute(submit(t.principals.ada, answers, testSettings({ dailyCap: 2 })), { stripId: "s", ports: t.ports });
    assert.equal(ok.ok && ok.value.usedToday, 2);
  } finally {
    t.cleanup();
  }
});

matrix("two submits at once: one stores its row and the other fails without storing", async (database) => {
  const t = await makeTestPorts({ database });
  try {
    await seedConversation(t.ports, accountOf(t.principals.ada), "c1", waiting);
    const [a, b] = await Promise.all([
      openSubmit.execute(submit(t.principals.ada, answers), { stripId: "s1", ports: t.ports }),
      openSubmit.execute(submit(t.principals.ada, answers), { stripId: "s2", ports: t.ports }),
    ]);
    assert.equal([a, b].filter((r) => r.ok).length, 1);
    const rows = await loadRows(t.ports.database.read("chat_messages"), "c1");
    assert.equal(rows.ok && rows.value.length, 3);
  } finally {
    t.cleanup();
  }
});

test("db.chat.openSubmit: an anonymous caller is unauthorized", async () => {
  const t = await makeTestPorts();
  await seedConversation(t.ports, accountOf(t.principals.ada), "c1", waiting);
  const r = await openSubmit.execute(submit({ kind: "anonymous", ip: "1.1.1.1" }, answers), { stripId: "s", ports: t.ports });
  assert.equal(!r.ok && r.error.kind, "unauthorized");
});
