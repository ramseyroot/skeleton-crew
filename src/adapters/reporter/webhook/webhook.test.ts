import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { makeError } from "../../../lib/result.ts";
import { createFixedClock } from "../../clock/fixed/index.ts";
import { createMemoryLogger } from "../../logger/memory/index.ts";
import { errorMap } from "./errors.ts";
import { SIGNATURE_HEADER, checkWebhookUrl, createWebhookReporter, signBody } from "./index.ts";

type Answer = { status: number; headers: Record<string, string>; body: string | null };
const answers = JSON.parse(readFileSync(new URL("./fixtures/answers.json", import.meta.url), "utf8")) as Record<string, Answer>;

const URL_ = "https://hooks.example.com/alerts/T0ken-in-path-abcdef";
const SECRET = "whsec_0123456789abcdef";
const clock = createFixedClock("2026-12-08T10:00:00.000Z");

type Call = { url: string; init: RequestInit };

function harness(sequence: (string | "throw")[], secret = SECRET) {
  const calls: Call[] = [];
  const waits: number[] = [];
  const logger = createMemoryLogger({ env: "prod", clock });
  let i = 0;
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const name = sequence[i++] ?? "ok";
    if (name === "throw") throw new TypeError("fetch failed");
    const a = answers[name]!;
    return new Response(a.body, { status: a.status, headers: a.headers });
  }) as unknown as typeof fetch;
  const reporter = createWebhookReporter({ url: URL_, secret, app: "pharmadb", clock, logger, fetch: fakeFetch, sleep: async (ms) => { waits.push(ms); } });
  return { reporter, calls, waits, logger };
}

const boom = makeError("upstream", "api.ghana.fetchPage", "strip-4", "Ghana FDA answered 503");
const context = { strip: "ghana.fetchPage", stripId: "strip-4", env: "prod", details: { start: 1200 }, input: { start: 1200, length: 100 } };

test("webhook: POSTs the alert as JSON, version 1, with a signature over the exact body", async () => {
  const h = harness(["ok"]);
  h.reporter.report(boom, context);
  await h.reporter.flush(1000);
  assert.equal(h.calls.length, 1);
  const { url, init } = h.calls[0]!;
  assert.equal(url, URL_);
  assert.equal(init.method, "POST");
  const headers = init.headers as Record<string, string>;
  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers["user-agent"], "pharmadb-reporter/1");
  const body = String(init.body);
  assert.equal(headers[SIGNATURE_HEADER], signBody(SECRET, body));
  const alert = JSON.parse(body) as Record<string, unknown>;
  assert.equal(alert.version, 1);
  assert.equal(alert.kind, "upstream");
  assert.equal(alert.step, "api.ghana.fetchPage");
  assert.equal(alert.input, '{"start":1200,"length":100}');
  assert.deepEqual(alert.details, { start: 1200 });
});

test("webhook: the secret is never sent, and no signature is sent without one", async () => {
  const h = harness(["ok"]);
  h.reporter.report(makeError("unexpected", "a.b.c", "s", `secret was ${SECRET}`), context);
  await h.reporter.flush(1000);
  const sent = JSON.stringify(h.calls[0]?.init);
  assert.equal(sent.includes(SECRET), false);

  const unsigned = harness(["ok"], "");
  unsigned.reporter.report(boom, context);
  await unsigned.reporter.flush(1000);
  assert.equal(SIGNATURE_HEADER in (unsigned.calls[0]?.init.headers as Record<string, string>), false);
});

test("webhook: any 2xx is success", async () => {
  for (const name of ["ok", "accepted", "no-content"]) {
    const h = harness([name]);
    h.reporter.report(boom, context);
    await h.reporter.flush(1000);
    assert.equal(h.logger.entries.length, 0, name);
  }
});

test("webhook: 400 and 403 are not retried; the failure is logged without the URL or secret", async () => {
  for (const name of ["bad-request", "forbidden"]) {
    const h = harness([name]);
    h.reporter.report(boom, context);
    await h.reporter.flush(1000);
    assert.equal(h.calls.length, 1, name);
    assert.equal(h.logger.entries.length, 1, name);
    const logged = JSON.stringify(h.logger.entries);
    assert.equal(logged.includes("hooks.example.com"), false);
    assert.equal(logged.includes(SECRET), false);
  }
});

test("webhook: 429 is retried after Retry-After; 502 and network failures are retried once", async () => {
  const limited = harness(["too-many", "ok"]);
  limited.reporter.report(boom, context);
  await limited.reporter.flush(1000);
  assert.equal(limited.calls.length, 2);
  assert.deepEqual(limited.waits, [2000]);

  for (const seq of [["bad-gateway", "bad-gateway"], ["throw", "throw"]] as const) {
    const h = harness([...seq]);
    h.reporter.report(boom, context);
    await h.reporter.flush(1000);
    assert.equal(h.calls.length, 2, seq[0]);
    assert.equal(h.logger.entries.length, 1, seq[0]);
  }
});

test("checkWebhookUrl: https anywhere, http only on localhost, nothing else", () => {
  assert.deepEqual(checkWebhookUrl("https://hooks.example.com/x"), { ok: true, host: "hooks.example.com" });
  assert.deepEqual(checkWebhookUrl("http://localhost:8787/hook"), { ok: true, host: "localhost" });
  assert.deepEqual(checkWebhookUrl("http://127.0.0.1/hook"), { ok: true, host: "127.0.0.1" });
  assert.equal(checkWebhookUrl("http://hooks.example.com/x").ok, false);
  assert.equal(checkWebhookUrl("ftp://hooks.example.com/x").ok, false);
  assert.equal(checkWebhookUrl("not a url").ok, false);
});

test("webhook: creating one with a bad URL fails, so startup can report it", () => {
  assert.throws(() => createWebhookReporter({ url: "http://hooks.example.com", secret: "", app: "a", clock, logger: createMemoryLogger({ env: "prod", clock }) }), /https/);
});

test("webhook: unmapped failures are unexpected", () => {
  assert.equal(errorMap.map(new Error("x")), "unexpected");
});
