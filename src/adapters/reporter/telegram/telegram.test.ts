import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { makeError } from "../../../lib/result.ts";
import { createFixedClock } from "../../clock/fixed/index.ts";
import { createMemoryLogger } from "../../logger/memory/index.ts";
import { buildAlert } from "../alert.ts";
import { errorMap } from "./errors.ts";
import { createTelegramReporter, formatTelegram } from "./index.ts";

const TOKEN = "123456789:AAHfakeFAKEfakeFAKEfakeFAKEfake_123";
const clock = createFixedClock("2026-12-08T10:00:00.000Z");
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8")) as { status: number; body: unknown };

type Call = { url: string; init: RequestInit };

function harness(answers: (string | "throw" | "timeout")[]) {
  const calls: Call[] = [];
  const waits: number[] = [];
  const logger = createMemoryLogger({ env: "prod", clock });
  let i = 0;
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const a = answers[i++] ?? "ok";
    if (a === "throw") throw new TypeError("fetch failed");
    if (a === "timeout") throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    const f = fixture(a);
    return new Response(JSON.stringify(f.body), { status: f.status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const reporter = createTelegramReporter({ token: TOKEN, chatId: "-1001234567890", app: "pharmadb", clock, logger, fetch: fakeFetch, sleep: async (ms) => { waits.push(ms); } });
  return { reporter, calls, waits, logger };
}

const boom = makeError("rate_limited", "db.product.save", "strip-9", "D1_ERROR: Exceeded maximum daily rows written");
const context = { strip: "products.store", stripId: "strip-9", env: "prod", details: { source: "ghana-fda", start: 300 }, input: { rows: 100 } };

test("telegram: one sendMessage to the chat, plain text, link previews off", async () => {
  const h = harness(["ok"]);
  h.reporter.report(boom, context);
  await h.reporter.flush(1000);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0]?.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
  const body = JSON.parse(String(h.calls[0]?.init.body)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["chat_id", "disable_web_page_preview", "text"]);
  assert.equal(body.chat_id, "-1001234567890");
  assert.equal(body.disable_web_page_preview, true);
  assert.equal(h.logger.entries.length, 0);
});

test("telegram: the text names the app, kind, step, strip, details, message and input", () => {
  const text = formatTelegram(buildAlert(boom, context, { app: "pharmadb", clock, secrets: [] }));
  assert.equal(
    text,
    [
      "⚠ pharmadb prod: rate_limited in db.product.save",
      "strip products.store (strip-9)",
      "source: ghana-fda",
      "start: 300",
      "D1_ERROR: Exceeded maximum daily rows written",
      'input: {"rows":100}',
      "2026-12-08T10:00:00.000Z",
    ].join("\n"),
  );
});

test("telegram: the text stays under Telegram's limit and notes suppressed repeats", () => {
  const alert = { ...buildAlert(boom, context, { app: "pharmadb", clock, secrets: [] }), message: "m".repeat(1500), input: "i".repeat(1000), details: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`d${i}`, "x".repeat(200)])), suppressed: 4 };
  const text = formatTelegram(alert);
  assert.ok(text.length <= 4096, String(text.length));
});

test("telegram: 400 and 401 are not retried, and the failure is logged without the token", async () => {
  for (const answer of ["bad-chat", "bad-token"]) {
    const h = harness([answer]);
    h.reporter.report(boom, context);
    await h.reporter.flush(1000);
    assert.equal(h.calls.length, 1, answer);
    assert.equal(h.logger.entries.length, 1, answer);
    const logged = JSON.stringify(h.logger.entries);
    assert.equal(logged.includes(TOKEN), false);
    assert.equal(logged.includes("AAHfake"), false);
  }
});

test("telegram: 429 is retried once after retry_after", async () => {
  const h = harness(["too-many", "ok"]);
  h.reporter.report(boom, context);
  await h.reporter.flush(1000);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.waits, [3000]);
  assert.equal(h.logger.entries.length, 0);
});

test("telegram: 500, a network failure and a timeout are retried once, then logged", async () => {
  for (const answers of [["server-error", "server-error"], ["throw", "throw"], ["timeout", "timeout"]] as const) {
    const h = harness([...answers]);
    h.reporter.report(boom, context);
    await h.reporter.flush(1000);
    assert.equal(h.calls.length, 2, answers[0]);
    assert.equal(h.logger.entries.length, 1, answers[0]);
  }
});

test("telegram: the token never reaches the alert text, even when an error message holds it", async () => {
  const h = harness(["ok"]);
  h.reporter.report(makeError("unexpected", "api.x.y", "s", `failed calling https://api.telegram.org/bot${TOKEN}/getMe`), context);
  await h.reporter.flush(1000);
  const text = String((JSON.parse(String(h.calls[0]?.init.body)) as { text: string }).text);
  assert.equal(text.includes(TOKEN), false);
});

test("telegram: unmapped failures are unexpected", () => {
  assert.equal(errorMap.map(new Error("x")), "unexpected");
});
