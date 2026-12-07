// The six routes through the API pipeline (`createApiHandler`), with a session and with an API key. The accounts and
// api-keys features are not imported here (a feature never imports another): a small stand-in feature does the sign-in.

import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { buildApiDeps } from "../../app/api.ts";
import type { FeatureModule } from "../../lib/feature.ts";
import { createApiHandler } from "../../lib/http.ts";
import type { Endpoint } from "../../lib/http.ts";
import { err, makeError, ok } from "../../lib/result.ts";
import { defineTool } from "../../ports/llm.ts";
import { SESSION_COOKIE } from "../../shared/session.ts";
import { deleteEndpoint, historyEndpoint, listEndpoint, sendEndpoint, startEndpoint, submitResultsEndpoint } from "./endpoints.ts";
import { aiChatFeature } from "./feature.ts";
import { chatTools } from "./tools.ts";
import { DATABASE_KINDS, makeTestPorts, scriptedLlm, spyLlm } from "./testing.ts";
import type { DatabaseKind } from "./testing.ts";

function matrix(name: string, body: (database: DatabaseKind) => Promise<void>) {
  for (const database of DATABASE_KINDS) test(`ai-chat endpoints [db ${database}]: ${name}`, () => body(database));
}

const BASE = "http://localhost/api/v1/chat/conversations";

async function setup(database: DatabaseKind, script: Parameters<typeof scriptedLlm>[0] = [{ text: "Hello from the model." }]) {
  chatTools.push(defineTool({ name: "lookup", description: "Looks something up", inputSchema: z.object({ q: z.string() }), readOnly: true }));
  const spy = spyLlm(scriptedLlm(script));
  const t = await makeTestPorts({ database, llm: spy.llm });
  const idOf = (p: (typeof t.principals)[keyof typeof t.principals]) => (p.kind === "anonymous" ? "" : p.accountId);
  // Sessions "ada-session" and "grace-session", and keys "ada-key" and "grace-key".
  const signIn: FeatureModule = {
    name: "stand-in",
    collections: [],
    api: {
      sessionPrincipal: async (token) =>
        token === "ada-session" ? ok(t.principals.ada) : token === "grace-session" ? ok(t.principals.grace) : err(makeError("unauthorized", "test", "s", "no session")),
      keyPrincipal: async (key) =>
        key === "ada-key"
          ? ok({ kind: "key" as const, accountId: idOf(t.principals.ada), keyId: "k1", role: "user" as const })
          : err(makeError("unauthorized", "test", "s", "no key")),
    },
  };
  const handle = createApiHandler(buildApiDeps([aiChatFeature, signIn], async () => t.ports));
  const ada = { cookie: `${SESSION_COOKIE}=ada-session` };
  const grace = { cookie: `${SESSION_COOKIE}=grace-session` };
  const key = { authorization: "Bearer ada-key" };
  const call = async <I, O>(endpoint: Endpoint<I, O>, method: string, path: string, headers: Record<string, string>, body?: unknown) => {
    const res = await handle(
      new Request(`${BASE}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }),
      endpoint,
    );
    return { res, json: (await res.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string; request_id: string } } };
  };
  const done = () => {
    chatTools.length = 0;
    t.cleanup();
  };
  return { ...t, spy, handle, call, ada, grace, key, done };
}

matrix("start, list, send, history and delete with a session", async (database) => {
  const t = await setup(database);
  try {
    const started = await t.call(startEndpoint, "POST", "", t.ada, { title: "  Plans " });
    assert.equal(started.res.status, 201);
    const id = String(started.json.data?.id);
    assert.ok(id.length > 0);
    assert.ok(started.res.headers.get("x-request-id"));

    const sent = await t.call(sendEndpoint, "POST", `/${id}/messages`, t.ada, { text: "hi" });
    assert.equal(sent.res.status, 200);
    assert.deepEqual(sent.json.data, { text: "Hello from the model.", pending: [], model: "canned-1", usage: sent.json.data?.usage });

    const list = await t.call(listEndpoint, "GET", "?limit=5", t.ada);
    assert.equal(list.res.status, 200);
    assert.deepEqual((list.json.data?.items as { id: string; title: string }[]).map((c) => [c.id, c.title]), [[id, "Plans"]]);

    const history = await t.call(historyEndpoint, "GET", `/${id}/messages`, t.ada);
    assert.equal(history.res.status, 200);
    assert.deepEqual((history.json.data?.items as { kind: string; message: { role: string } }[]).map((m) => m.message.role), ["user", "assistant"]);

    const removed = await t.call(deleteEndpoint, "DELETE", `/${id}`, t.ada);
    assert.deepEqual([removed.res.status, removed.json.data], [200, { deleted: true }]);
    const gone = await t.call(historyEndpoint, "GET", `/${id}/messages`, t.ada);
    assert.equal(gone.res.status, 404);
  } finally {
    t.done();
  }
});

matrix("an API key works the same as a session", async (database) => {
  const t = await setup(database);
  try {
    const started = await t.call(startEndpoint, "POST", "", t.key);
    assert.equal(started.res.status, 201);
    const id = String(started.json.data?.id);
    const sent = await t.call(sendEndpoint, "POST", `/${id}/messages`, t.key, { text: "hi" });
    assert.equal(sent.res.status, 200);
    const sameAccount = await t.call(historyEndpoint, "GET", `/${id}/messages`, t.ada);
    assert.equal(sameAccount.res.status, 200, "the key and the session are the same account");
  } finally {
    t.done();
  }
});

matrix("an anonymous caller and a wrong key are 401 on every route", async (database) => {
  const t = await setup(database);
  try {
    const routes: [Endpoint<never, unknown>, string, string][] = [
      [startEndpoint as never, "POST", ""],
      [listEndpoint as never, "GET", ""],
      [deleteEndpoint as never, "DELETE", "/c1"],
      [historyEndpoint as never, "GET", "/c1/messages"],
      [sendEndpoint as never, "POST", "/c1/messages"],
      [submitResultsEndpoint as never, "POST", "/c1/results"],
    ];
    for (const [endpoint, method, path] of routes) {
      for (const headers of [{}, { authorization: "Bearer wrong-key" }] as Record<string, string>[]) {
        const r = await t.call(endpoint, method, path, headers, method === "POST" ? { text: "x", results: [] } : undefined);
        assert.equal(r.res.status, 401, `${method} ${path}`);
      }
    }
    assert.equal(t.spy.inputs.length, 0);
  } finally {
    t.done();
  }
});

matrix("a stranger and a missing id answer the same 404 on every route that takes an id", async (database) => {
  const t = await setup(database);
  try {
    const started = await t.call(startEndpoint, "POST", "", t.ada);
    const id = String(started.json.data?.id);
    const routes: [Endpoint<never, unknown>, string, (id: string) => string, unknown][] = [
      [deleteEndpoint as never, "DELETE", (i) => `/${i}`, undefined],
      [historyEndpoint as never, "GET", (i) => `/${i}/messages`, undefined],
      [sendEndpoint as never, "POST", (i) => `/${i}/messages`, { text: "hi" }],
      [submitResultsEndpoint as never, "POST", (i) => `/${i}/results`, { results: [{ callId: "a", name: "lookup", result: 1 }] }],
    ];
    for (const [endpoint, method, path, body] of routes) {
      const stranger = await t.call(endpoint, method, path(id), t.grace, body);
      const missing = await t.call(endpoint, method, path("no-such-id"), t.grace, body);
      assert.equal(stranger.res.status, 404, `${method} ${path(id)}`);
      assert.equal(missing.res.status, 404);
      assert.equal(stranger.json.error?.message, missing.json.error?.message);
      assert.equal(stranger.json.error?.code, "not_found");
    }
    assert.equal(t.spy.inputs.length, 0);
  } finally {
    t.done();
  }
});

matrix("a bad body, a bad page size and a bad input limit are 400", async (database) => {
  const t = await setup(database);
  try {
    const id = String((await t.call(startEndpoint, "POST", "", t.ada)).json.data?.id);
    const bad: [Endpoint<never, unknown>, string, string, unknown][] = [
      [startEndpoint as never, "POST", "", "{not json"],
      [startEndpoint as never, "POST", "", { title: 5 }],
      [startEndpoint as never, "POST", "", { title: "x".repeat(81) }],
      [sendEndpoint as never, "POST", `/${id}/messages`, "{not json"],
      [sendEndpoint as never, "POST", `/${id}/messages`, {}],
      [sendEndpoint as never, "POST", `/${id}/messages`, { text: 5 }],
      [sendEndpoint as never, "POST", `/${id}/messages`, { text: "" }],
      [sendEndpoint as never, "POST", `/${id}/messages`, { text: "x".repeat(4001) }],
      [sendEndpoint as never, "POST", `/${id}/messages`, { text: "hi", inputLimit: 0 }],
      [sendEndpoint as never, "POST", `/${id}/messages`, { text: "hi", inputLimit: "many" }],
      [submitResultsEndpoint as never, "POST", `/${id}/results`, {}],
      [submitResultsEndpoint as never, "POST", `/${id}/results`, { results: "no" }],
      [listEndpoint as never, "GET", "?limit=0", undefined],
      [listEndpoint as never, "GET", "?limit=abc", undefined],
      [listEndpoint as never, "GET", "?limit=101", undefined],
      [historyEndpoint as never, "GET", `/${id}/messages?limit=-1`, undefined],
    ];
    for (const [endpoint, method, path, body] of bad) {
      const r = await t.call(endpoint, method, path, t.ada, body);
      assert.equal(r.res.status, 400, `${method} ${path} ${JSON.stringify(body)?.slice(0, 40)}`);
      assert.equal(r.json.error?.code, "validation");
    }
    assert.equal(t.spy.inputs.length, 0);
  } finally {
    t.done();
  }
});

matrix("the summary rows are returned only with summaries=1", async (database) => {
  const t = await setup(database);
  try {
    const id = String((await t.call(startEndpoint, "POST", "", t.ada)).json.data?.id);
    await t.call(sendEndpoint, "POST", `/${id}/messages`, t.ada, { text: "hi" });
    await t.ports.database.write("chat_messages").create({
      id: "sum-1", conversationId: id, accountId: "x", seq: 0, slot: `${id}:s000001`, kind: "summary", role: "summary", content: JSON.stringify({ text: "gist", coversSeq: 1 }), dayKey: "x",
    });
    const plain = await t.call(historyEndpoint, "GET", `/${id}/messages`, t.ada);
    const withSummary = await t.call(historyEndpoint, "GET", `/${id}/messages?summaries=1`, t.ada);
    assert.equal((plain.json.data?.items as unknown[]).length, 2);
    assert.equal((withSummary.json.data?.items as unknown[]).length, 3);
  } finally {
    t.done();
  }
});

matrix("tool calls: send returns them as pending, and results go back through the results route", async (database) => {
  const t = await setup(database, [{ toolCalls: [{ id: "call-1", name: "lookup", input: { q: "weather" } }] }, { text: "Sunny." }]);
  try {
    const id = String((await t.call(startEndpoint, "POST", "", t.ada)).json.data?.id);
    const sent = await t.call(sendEndpoint, "POST", `/${id}/messages`, t.ada, { text: "weather?" });
    assert.deepEqual(sent.json.data?.pending, [{ id: "call-1", name: "lookup", input: { q: "weather" } }]);
    const blocked = await t.call(sendEndpoint, "POST", `/${id}/messages`, t.ada, { text: "again" });
    assert.equal(blocked.res.status, 400);
    const results = await t.call(submitResultsEndpoint, "POST", `/${id}/results`, t.ada, { results: [{ callId: "call-1", name: "lookup", result: { sky: "sunny" } }] });
    assert.equal(results.res.status, 200);
    assert.equal(results.json.data?.text, "Sunny.");
  } finally {
    t.done();
  }
});

matrix("the daily cap is a 429 and a model failure is a 502 with a message that holds nothing from the chat", async (database) => {
  const t = await setup(database, [{ fail: "upstream", retryable: true }]);
  try {
    const id = String((await t.call(startEndpoint, "POST", "", t.ada)).json.data?.id);
    const failed = await t.call(sendEndpoint, "POST", `/${id}/messages`, t.ada, { text: "SECRET-WORDS" });
    assert.equal(failed.res.status, 502);
    assert.equal(JSON.stringify(failed.json).includes("SECRET"), false);
    const failedAgain = await t.call(sendEndpoint, "POST", `/${id}/messages`, t.ada, { text: "second" });
    assert.equal(failedAgain.res.status, 502);
    // The pipeline passes no settings, so the cap is the one in settings.ts. Fill the day with user rows to reach it.
    for (let i = 0; i < 100; i++) {
      await t.ports.database.write("chat_messages").create({
        id: `fill-${i}`, conversationId: "other", accountId: "x", seq: i + 1, slot: `other:${i}`, kind: "message", role: "user", content: "{}",
        dayKey: `${t.principals.ada.kind === "user" ? t.principals.ada.accountId : ""}:2026-11-23`,
      });
    }
    const capped = await t.call(sendEndpoint, "POST", `/${id}/messages`, t.ada, { text: "third" });
    assert.equal(capped.res.status, 429);
    assert.equal(capped.json.error?.code, "rate_limited");
  } finally {
    t.done();
  }
});
