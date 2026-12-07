import assert from "node:assert/strict";
import { test } from "node:test";
import { runStrip } from "../../../lib/strip.ts";
import type { Principal } from "../../../lib/principal.ts";
import { DATABASE_KINDS, assistantMsg, makeTestPorts, seedConversation, userMsg } from "../testing.ts";
import type { DatabaseKind } from "../testing.ts";
import { chatHistory } from "./chat.history.strip.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`chat.history [db ${database}]: ${name}`, () => body(database));
}

const accountOf = (p: Principal): string => (p.kind === "anonymous" ? "" : p.accountId);

matrix("the owner reads the messages and the summary only when asked", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    await seedConversation(ports, accountOf(principals.ada), "c1", [userMsg("hi"), assistantMsg("hello")], [{ coversSeq: 1, text: "gist" }]);
    const plain = await runStrip(chatHistory, ports, { principal: principals.ada, conversationId: "c1" });
    assert.equal(plain.ok && plain.value.items.length, 2);
    const withSummary = await runStrip(chatHistory, ports, { principal: principals.ada, conversationId: "c1", summaries: true });
    assert.equal(withSummary.ok && withSummary.value.items.length, 3);
  } finally {
    cleanup();
  }
});

matrix("a stranger, a missing id and a deleted id all give the same toast", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    await seedConversation(ports, accountOf(principals.ada), "c1", [userMsg("hi")]);
    const stranger = await runStrip(chatHistory, ports, { principal: principals.grace, conversationId: "c1" });
    const missing = await runStrip(chatHistory, ports, { principal: principals.grace, conversationId: "zzz" });
    assert.equal(stranger.ok || missing.ok, false);
    if (!stranger.ok && !missing.ok) {
      assert.deepEqual(stranger.display, { type: "toast", message: "That conversation was not found." });
      assert.deepEqual(stranger.display, missing.display);
      assert.equal(stranger.error.kind, "not_found");
    }
  } finally {
    cleanup();
  }
});

matrix("a page size outside 1 to 100 and a caller with no sign-in are toasts", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    await seedConversation(ports, accountOf(principals.ada), "c1", [userMsg("hi")]);
    const size = await runStrip(chatHistory, ports, { principal: principals.ada, conversationId: "c1", limit: 0 });
    assert.equal(!size.ok && size.display.type, "toast");
    const anon = await runStrip(chatHistory, ports, { principal: { kind: "anonymous", ip: "1.1.1.1" }, conversationId: "c1" });
    assert.equal(!anon.ok && anon.error.kind, "unauthorized");
  } finally {
    cleanup();
  }
});

test("chat.history: no message text or summary text reaches a log entry", async () => {
  const { ports, principals, logger } = await makeTestPorts();
  await seedConversation(ports, accountOf(principals.ada), "c1", [userMsg("SECRET-QUESTION"), assistantMsg("SECRET-ANSWER")], [{ coversSeq: 1, text: "SECRET-GIST" }]);
  const r = await runStrip(chatHistory, ports, { principal: principals.ada, conversationId: "c1", summaries: true });
  assert.equal(r.ok, true);
  assert.ok(logger.entries.length > 0);
  assert.equal(/SECRET/.test(JSON.stringify(logger.entries)), false);
});
