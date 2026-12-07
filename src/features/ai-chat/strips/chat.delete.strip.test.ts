import assert from "node:assert/strict";
import { test } from "node:test";
import { runStrip } from "../../../lib/strip.ts";
import type { Principal } from "../../../lib/principal.ts";
import { DATABASE_KINDS, assistantMsg, makeTestPorts, seedConversation, userMsg } from "../testing.ts";
import type { DatabaseKind } from "../testing.ts";
import { chatDelete } from "./chat.delete.strip.ts";
import { chatHistory } from "./chat.history.strip.ts";
import { chatList } from "./chat.list.strip.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`chat.delete [db ${database}]: ${name}`, () => body(database));
}

const accountOf = (p: Principal): string => (p.kind === "anonymous" ? "" : p.accountId);

matrix("a deleted conversation is gone from the list, and the history answers not_found", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    await seedConversation(ports, accountOf(principals.ada), "c1", [userMsg("hi"), assistantMsg("hello")], [{ coversSeq: 1, text: "gist" }]);
    const deleted = await runStrip(chatDelete, ports, { principal: principals.ada, conversationId: "c1" });
    assert.deepEqual(deleted.ok && deleted.value, { deleted: true });
    const list = await runStrip(chatList, ports, { principal: principals.ada });
    assert.deepEqual(list.ok && list.value.items, []);
    const history = await runStrip(chatHistory, ports, { principal: principals.ada, conversationId: "c1", summaries: true });
    assert.equal(!history.ok && history.error.kind, "not_found");
    const rows = await ports.database.read("chat_messages").list();
    assert.equal(rows.ok && rows.value.items.length, 0);
  } finally {
    cleanup();
  }
});

matrix("a stranger gets a not_found toast and the conversation stays", async (database) => {
  const { ports, principals, cleanup } = await makeTestPorts({ database });
  try {
    await seedConversation(ports, accountOf(principals.ada), "c1", [userMsg("hi")]);
    const r = await runStrip(chatDelete, ports, { principal: principals.grace, conversationId: "c1" });
    assert.equal(r.ok, false);
    if (!r.ok) assert.deepEqual(r.display, { type: "toast", message: "That conversation was not found." });
    const still = await runStrip(chatHistory, ports, { principal: principals.ada, conversationId: "c1" });
    assert.equal(still.ok && still.value.items.length, 1);
  } finally {
    cleanup();
  }
});

test("chat.delete: no message text reaches a log entry", async () => {
  const { ports, principals, logger } = await makeTestPorts();
  await seedConversation(ports, accountOf(principals.ada), "c1", [userMsg("SECRET-WORDS")]);
  await runStrip(chatDelete, ports, { principal: principals.ada, conversationId: "c1" });
  assert.ok(logger.entries.length > 0);
  assert.equal(JSON.stringify(logger.entries).includes("SECRET-WORDS"), false);
});
