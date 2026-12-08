import assert from "node:assert/strict";
import { test } from "node:test";
import { makeError } from "../../lib/result.ts";
import type { Clock } from "../../ports/clock.ts";
import { createFixedClock } from "../clock/fixed/index.ts";
import { createMemoryLogger } from "../logger/memory/index.ts";
import type { Alert, Delivery } from "./alert.ts";
import { buildAlert, cap, createFloodControl, createSender, flushAll, inputText, retryAfterSeconds, scrub } from "./alert.ts";

const TOKEN = "123456789:AAHfakeFAKEfakeFAKEfakeFAKEfake_123";
const KEY = "sk_live_abcdefghijklmnop";

// ---- scrub ----------------------------------------------------------------------

const scrubCases: [string, string, string][] = [
  ["known secret value", `failed with key ${KEY} here`, "failed with key [secret] here"],
  ["telegram bot url", `POST https://api.telegram.org/bot${TOKEN}/sendMessage`, "POST https://api.telegram.org/bot[secret]/sendMessage"],
  ["bare telegram token", `token is ${TOKEN.replace("123456789", "987654321")}`, "token is [secret]"],
  ["bearer token", "Authorization: Bearer abc.def.ghi", "Authorization: [secret]"],
  ["bearer alone", "sent Bearer abc.def-ghi", "sent Bearer [secret]"],
  ["url password", "connect postgres://admin:hunter2@db.local/app", "connect postgres://[secret]@db.local/app"],
  ["query key", "GET /v1/x?api_key=abc123&page=2", "GET /v1/x?api_key=[secret]&page=2"],
  ["json password", '{"user":"ada","password":"hunter2"}', '{"user":"ada","password":"[secret]"}'],
  ["long mixed run", "sig 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 end", "sig [secret] end"],
];

for (const [name, input, expected] of scrubCases) {
  test(`scrub: ${name}`, () => {
    assert.equal(scrub(input, [KEY]), expected);
  });
}

const untouched = [
  "D1_ERROR: Exceeded maximum daily rows written. Limits reset at 00:00 UTC.",
  "Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.",
  "store failed: rate_limited",
  "product 3f2c1a9e-8b7d-4c6e-9a5f-1d2e3c4b5a69 not found",
  "src/adapters/reporter/telegram/index.ts line 40",
  "status 503: upstream connect error",
  "INSERT INTO products (reg_no, name) VALUES (?, ?)",
];

for (const text of untouched) {
  test(`scrub: leaves ordinary text alone: ${text.slice(0, 40)}`, () => {
    assert.equal(scrub(text, [KEY]), text);
  });
}

test("scrub: short secrets are not replaced, so common words survive", () => {
  assert.equal(scrub("the key is short", ["short"]), "the key is short");
});

test("cap: keeps short text, cuts long text with an ellipsis", () => {
  assert.equal(cap("abc", 5), "abc");
  assert.equal(cap("abcdefgh", 5), "abcd…");
  assert.equal(cap("x".repeat(2000), 1500).length, 1500);
});

// ---- inputText ------------------------------------------------------------------

test("inputText: objects become JSON, secret keys are hidden at any depth", () => {
  const text = inputText({ regNo: "A4-1234", nested: { password: "hunter2", Token: "t" }, list: [{ apiKey: "k" }] });
  assert.equal(text, '{"regNo":"A4-1234","nested":{"password":"[secret]","Token":"[secret]"},"list":[{"apiKey":"[secret]"}]}');
});

test("inputText: strings stay as they are, undefined is empty, cycles are not shown", () => {
  assert.equal(inputText("page 3"), "page 3");
  assert.equal(inputText(undefined), "");
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.equal(inputText(loop), "(input not shown)");
  assert.equal(inputText(10n), "(input not shown)");
});

test("inputText: secret values are scrubbed and the text is capped", () => {
  assert.equal(inputText({ note: `uses ${KEY}` }, [KEY]), '{"note":"uses [secret]"}');
  assert.equal(inputText({ rows: "x".repeat(5000) }).length, 1000);
  assert.equal(inputText({ rows: "x".repeat(5000) }, [], 50_000).length, 5011);
});

// ---- buildAlert -----------------------------------------------------------------

const clock = createFixedClock("2026-12-08T10:00:00.000Z");
const opts = { app: "demo", clock, secrets: [KEY] };

test("buildAlert: carries every fact, scrubbed", () => {
  const error = makeError("rate_limited", "db.product.save", "strip-9", `D1_ERROR: quota exceeded for ${KEY}`, { retryable: false });
  const alert = buildAlert(error, { strip: "products.store", stripId: "strip-9", env: "prod", details: { job: "fill", start: 300, note: `k=${KEY}` }, input: { regNo: "A4-1" } }, opts);
  assert.deepEqual(alert, {
    version: 1,
    app: "demo",
    env: "prod",
    strip: "products.store",
    stripId: "strip-9",
    step: "db.product.save",
    kind: "rate_limited",
    retryable: false,
    message: "D1_ERROR: quota exceeded for [secret]",
    details: { job: "fill", start: 300, note: "k=[secret]" },
    input: '{"regNo":"A4-1"}',
    at: "2026-12-08T10:00:00.000Z",
    suppressed: 0,
  } satisfies Alert);
});

test("buildAlert: caps the message, the input and each detail", () => {
  const alert = buildAlert(makeError("unexpected", "a.b.c", "s", "m".repeat(3000)), { strip: "x", stripId: "s", env: "prod", details: { d: "d".repeat(500) }, input: "i".repeat(3000) }, opts);
  assert.equal(alert.message.length, 1500);
  assert.equal(alert.input.length, 1000);
  assert.equal(String(alert.details.d).length, 200);
});

test("buildAlert: never throws on missing or malformed parts", () => {
  const alert = buildAlert(null, null, opts);
  assert.equal(alert.step, "");
  assert.equal(alert.message, "");
  assert.equal(alert.input, "");
  const odd = buildAlert({ kind: 7 } as never, { details: { n: Number.NaN, o: {} } } as never, opts);
  assert.deepEqual(odd.details, {});
});

// ---- flood control --------------------------------------------------------------

function steppingClock(start: string): Clock & { advance(ms: number): void } {
  let t = Date.parse(start);
  return { now: () => new Date(t).toISOString(), advance: (ms) => { t += ms; } };
}

test("flood control: the same key is sent once per window, and the next alert carries the count", () => {
  const c = steppingClock("2026-12-08T10:00:00.000Z");
  const flood = createFloodControl(c);
  const a = buildAlert(makeError("unexpected", "a.b.c", "s", "m"), { strip: "x.y", stripId: "s", env: "prod" }, opts);
  assert.equal(flood(a)?.suppressed, 0);
  c.advance(60_000);
  assert.equal(flood(a), null);
  assert.equal(flood(a), null);
  c.advance(10 * 60_000);
  assert.equal(flood(a)?.suppressed, 2);
  assert.equal(flood({ ...a, kind: "network" })?.suppressed, 0);
});

test("flood control: keeps at most the set number of keys", () => {
  const c = steppingClock("2026-12-08T10:00:00.000Z");
  const flood = createFloodControl(c, 60_000, 2);
  const base = buildAlert(makeError("unexpected", "a.b.c", "s", "m"), { strip: "x", stripId: "s", env: "prod" }, opts);
  flood({ ...base, strip: "one" });
  flood({ ...base, strip: "two" });
  flood({ ...base, strip: "three" });
  assert.notEqual(flood({ ...base, strip: "one" }), null);
});

// ---- sender ---------------------------------------------------------------------

function harness(deliveries: (Delivery | "throw" | "hang")[]) {
  const logger = createMemoryLogger({ env: "prod", clock });
  const sent: Alert[] = [];
  const waits: number[] = [];
  let i = 0;
  const sender = createSender({
    adapter: "test",
    app: "demo",
    clock,
    logger,
    secrets: [KEY],
    sleep: async (ms) => { waits.push(ms); },
    deliver: (alert) => {
      sent.push(alert);
      const d = deliveries[i++] ?? { ok: true };
      if (d === "throw") return Promise.reject(new Error("socket"));
      if (d === "hang") return new Promise<Delivery>(() => {});
      return Promise.resolve(d);
    },
  });
  return { sender, sent, waits, logger };
}

const report = (s: { report: (e: never, c: never) => void }, kind = "unexpected", strip = "x.y") =>
  s.report(makeError(kind as never, "a.b.c", "s", `boom ${KEY}`) as never, { strip, stripId: "s", env: "prod" } as never);

test("sender: sends one alert per report, scrubbed, and flush waits for it", async () => {
  const h = harness([{ ok: true }]);
  report(h.sender);
  await h.sender.flush(1000);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0]?.message, "boom [secret]");
  assert.equal(h.sender.inFlight, 0);
  assert.equal(h.logger.entries.length, 0);
});

test("sender: a retryable failure is retried once, after the wait it asked for (at most 5 s)", async () => {
  const h = harness([{ ok: false, status: 429, retryable: true, retryAfterS: 30 }, { ok: true }]);
  report(h.sender);
  await h.sender.flush(1000);
  assert.equal(h.sent.length, 2);
  assert.deepEqual(h.waits, [5000]);
  assert.equal(h.logger.entries.length, 0);
});

test("sender: a final failure is logged once, without the message, and never thrown", async () => {
  const h = harness(["throw", "throw"]);
  assert.doesNotThrow(() => report(h.sender));
  await h.sender.flush(1000);
  assert.equal(h.sent.length, 2);
  assert.equal(h.logger.entries.length, 1);
  const entry = h.logger.entries[0];
  assert.deepEqual(entry?.data, { adapter: "test", status: "network", strip: "x.y" });
  assert.equal(JSON.stringify(entry).includes("boom"), false);
});

test("sender: a failure that is not retryable is not retried", async () => {
  const h = harness([{ ok: false, status: 401, retryable: false }]);
  report(h.sender);
  await h.sender.flush(1000);
  assert.equal(h.sent.length, 1);
  assert.equal(h.logger.entries[0]?.data?.status, "401");
});

test("sender: flush resolves within its timeout when a send never finishes", async () => {
  const h = harness(["hang"]);
  report(h.sender);
  const started = Date.now();
  await h.sender.flush(50);
  assert.ok(Date.now() - started < 1000);
  assert.equal(h.sender.inFlight, 1);
});

test("sender: repeats inside the window are not sent", async () => {
  const h = harness([]);
  report(h.sender);
  report(h.sender);
  report(h.sender, "network");
  await h.sender.flush(1000);
  assert.deepEqual(h.sent.map((a) => a.kind), ["unexpected", "network"]);
});

test("flushAll: resolves at once with nothing pending, and never rejects", async () => {
  await flushAll([], 10);
  await flushAll([Promise.reject(new Error("x"))], 10);
});

test("retryAfterSeconds: seconds, an HTTP date, or nothing", () => {
  assert.equal(retryAfterSeconds("3"), 3);
  assert.equal(retryAfterSeconds(null), undefined);
  assert.equal(retryAfterSeconds("soon"), undefined);
  assert.equal(retryAfterSeconds("Tue, 08 Dec 2026 10:00:10 GMT", Date.parse("2026-12-08T10:00:00Z")), 10);
});
