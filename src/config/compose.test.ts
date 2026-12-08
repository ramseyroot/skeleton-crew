import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { compose, composeOrThrow } from "./compose.ts";
import { profiles } from "./profiles.ts";
import { registry } from "./registry.ts";

const tmp = mkdtempSync(join(tmpdir(), "skel-compose-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const testLocal = {
  ...profiles.local,
  adapters: { ...profiles.local.adapters, logger: "memory" },
  paths: { database: join(tmp, "local.db"), storage: join(tmp, "local-files") },
};
const set = { local: testLocal, dev: profiles.dev, prod: profiles.prod };

const problemsOf = (r: ReturnType<typeof compose>): string[] => (r.ok ? [] : r.problems);

test("a missing or unknown APP_ENV stops startup with a readable message", () => {
  assert.match(problemsOf(compose({ env: {}, profiles: set })).join(), /APP_ENV is not set/);
  assert.match(problemsOf(compose({ env: { APP_ENV: "" }, profiles: set })).join(), /APP_ENV is not set/);
  const unknown = problemsOf(compose({ env: { APP_ENV: "staging" }, profiles: set }));
  assert.match(unknown.join(), /"staging", which is not a profile.*local, dev, prod/);
  assert.match(problemsOf(compose({ env: { APP_ENV: "__proto__" }, profiles: set })).join(), /not a profile/);
});

test("a profile that fails the schema lists every problem", () => {
  const broken = { ...testLocal, env: "nowhere", adapters: { ...testLocal.adapters, cache: "kv", database: "mongo" }, allowedHosts: "x" };
  const problems = problemsOf(compose({ env: { APP_ENV: "local" }, profiles: { ...set, local: broken } }));
  assert.equal(problems.length >= 4, true, problems.join("\n"));
  assert.equal(problems.some((p) => /adapters\.cache/.test(p)), true);
  assert.equal(problems.some((p) => /adapters\.database/.test(p)), true);
});

test("local with a non-local host does not start", () => {
  const local = { ...testLocal, allowedHosts: ["localhost", "db.example.com"] };
  const problems = problemsOf(compose({ env: { APP_ENV: "local" }, profiles: { ...set, local } }));
  assert.match(problems.join(), /local may only allow local hosts.*db\.example\.com/);
});

test("dev with a production host does not start", () => {
  const prod = { ...profiles.prod, allowedHosts: ["api.shop.com"] };
  const dev = { ...profiles.dev, allowedHosts: ["api.shop.com"] };
  const problems = problemsOf(compose({ env: { APP_ENV: "dev", DATABASE_PATH: join(tmp, "d.db"), STORAGE_PATH: join(tmp, "d") }, profiles: { ...set, dev, prod } }));
  assert.match(problems.join(), /dev lists production host\(s\): api\.shop\.com/);
});

test("an adapter that is not registered, or reaches a host the profile does not allow, stops startup", () => {
  const withoutSqlite = { ...registry, database: { memory: registry.database.memory! } };
  assert.match(
    problemsOf(compose({ env: { APP_ENV: "local" }, profiles: set, registry: withoutSqlite })).join(),
    /database adapter "sqlite", which is not registered/,
  );
  const remote = { ...registry, database: { ...registry.database, sqlite: { hosts: ["db.remote.io"], create: registry.database.sqlite!.create } } };
  assert.match(
    problemsOf(compose({ env: { APP_ENV: "local" }, profiles: set, registry: remote })).join(),
    /reaches db\.remote\.io, which profile local does not allow/,
  );
});

test("dev and prod need their own paths from the environment", () => {
  const problems = problemsOf(compose({ env: { APP_ENV: "dev" }, profiles: set }));
  assert.match(problems.join(), /DATABASE_PATH must be set/);
  assert.match(problems.join(), /STORAGE_PATH must be set/);
});

test("dev must not reuse the local paths", () => {
  const env = { APP_ENV: "dev", DATABASE_PATH: testLocal.paths.database, STORAGE_PATH: testLocal.paths.storage };
  const problems = problemsOf(compose({ env, profiles: set }));
  assert.match(problems.join(), /must not use the local database path/);
  assert.match(problems.join(), /must not use the local storage path/);
});

test("a valid profile builds working ports", async () => {
  const r = compose({ env: { APP_ENV: "local", APP_NAME: "demo" }, profiles: set });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const { ports, app, profile } = r.value;
  assert.equal(app, "demo");
  assert.equal(profile.env, "local");
  assert.equal(ports.database.name, "sqlite");
  assert.equal((await ports.database.health()).ok, true);
  assert.equal(typeof ports.ids.next(), "string");
  assert.match(ports.clock.now(), /Z$/);
  const put = await ports.storage.put("a/b.txt", new Uint8Array([1]), { contentType: "text/plain" });
  assert.equal(put.ok, true);
});

test("the shipped dev profile builds with its paths from the environment", async () => {
  const env = { APP_ENV: "dev", DATABASE_PATH: join(tmp, "dev", "app.db"), STORAGE_PATH: join(tmp, "dev", "files") };
  const r = compose({ env });
  assert.equal(r.ok, true, JSON.stringify(r));
  if (r.ok) assert.equal((await r.value.ports.database.health()).ok, true);
});

test("composeOrThrow reports all problems in one error", () => {
  assert.throws(
    () => composeOrThrow({ env: { APP_ENV: "dev" }, profiles: set }),
    (e: unknown) => e instanceof Error && /Startup stopped\. 2 problem\(s\)/.test(e.message) && /DATABASE_PATH/.test(e.message) && /STORAGE_PATH/.test(e.message),
  );
});

test("dev is true for local and dev, false for prod, and comes only from the profile", () => {
  const paths = (name: string) => ({ DATABASE_PATH: join(tmp, `${name}.db`), STORAGE_PATH: join(tmp, `${name}-files`), PAYSTACK_SECRET_KEY: "sk_test_x" });
  const local = compose({ env: { APP_ENV: "local" }, profiles: set });
  const dev = compose({ env: { APP_ENV: "dev", ...paths("flag-dev") } });
  const prod = compose({ env: { APP_ENV: "prod", ...paths("flag-prod") } });
  assert.equal(local.ok, true);
  assert.equal(dev.ok, true);
  assert.equal(prod.ok, true, JSON.stringify(prod));
  assert.equal(local.ok && local.value.dev, true);
  assert.equal(dev.ok && dev.value.dev, true);
  assert.equal(prod.ok && prod.value.dev, false);
  // No environment variable named DEV, APP_DEV or similar changes the answer.
  const forced = compose({ env: { APP_ENV: "prod", DEV: "true", APP_DEV: "1", NODE_ENV: "development", ...paths("flag-forced") } });
  assert.equal(forced.ok, true);
  assert.equal(forced.ok && forced.value.dev, false);
});

test("dev builds the none adapters, prod builds the log adapters, and the ports carry the environment name", () => {
  const paths = (name: string) => ({ DATABASE_PATH: join(tmp, `${name}.db`), STORAGE_PATH: join(tmp, `${name}-files`), PAYSTACK_SECRET_KEY: "sk_test_x" });
  const dev = compose({ env: { APP_ENV: "dev", ...paths("tel-dev") } });
  const prod = compose({ env: { APP_ENV: "prod", ...paths("tel-prod") } });
  assert.equal(dev.ok, true);
  assert.equal(prod.ok, true);
  assert.equal(dev.ok && dev.value.ports.env, "dev");
  assert.equal(prod.ok && prod.value.ports.env, "prod");
  // The none adapters have no memory of what they were given.
  assert.equal(dev.ok && "reports" in dev.value.ports.reporter, false);
  assert.equal(dev.ok && "points" in dev.value.ports.metrics, false);
});

test("a prod profile with reporting switched off does not start", () => {
  const prod = { ...profiles.prod, adapters: { ...profiles.prod.adapters, reporter: "none" } };
  const problems = problemsOf(compose({ env: { APP_ENV: "prod", DATABASE_PATH: join(tmp, "p.db"), STORAGE_PATH: join(tmp, "p-files") }, profiles: { ...set, prod } }));
  assert.match(problems.join(), /adapters\.reporter: prod must report/);
});

test("the platform ports are built from the profile: local auth, fake payments and a memory limiter outside prod", () => {
  const dev = compose({ env: { APP_ENV: "dev", DATABASE_PATH: join(tmp, "plat-dev.db"), STORAGE_PATH: join(tmp, "plat-dev-files") } });
  assert.equal(dev.ok, true, JSON.stringify(dev));
  if (!dev.ok) return;
  assert.equal(dev.value.ports.auth.name, "local");
  assert.equal(dev.value.ports.payments.name, "fake");
  assert.equal(dev.value.ports.limiter.name, "memory");
});

test("prod uses paystack and the database limiter, and needs PAYSTACK_SECRET_KEY", () => {
  const env = { APP_ENV: "prod", DATABASE_PATH: join(tmp, "plat-prod.db"), STORAGE_PATH: join(tmp, "plat-prod-files") };
  const missing = problemsOf(compose({ env }));
  assert.match(missing.join(), /uses paystack, so PAYSTACK_SECRET_KEY must be set/);
  const ok = compose({ env: { ...env, PAYSTACK_SECRET_KEY: "sk_test_x" } });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  if (ok.ok) {
    assert.equal(ok.value.ports.payments.name, "paystack");
    assert.equal(ok.value.ports.limiter.name, "database");
  }
});

test("paystack reaches api.paystack.co, so a profile that does not allow that host does not start", () => {
  const prod = { ...profiles.prod, allowedHosts: [] };
  const problems = problemsOf(compose({ env: { APP_ENV: "prod", DATABASE_PATH: join(tmp, "h.db"), STORAGE_PATH: join(tmp, "h-files"), PAYSTACK_SECRET_KEY: "k" }, profiles: { ...set, prod } }));
  assert.match(problems.join(), /payments adapter "paystack" reaches api\.paystack\.co, which profile prod does not allow/);
});

test("llm: local starts with the canned adapter and needs no key", () => {
  const r = compose({ env: { APP_ENV: "local" }, profiles: set });
  assert.equal(r.ok, true, JSON.stringify(r));
  if (r.ok) assert.equal(r.value.ports.llm.name, "canned");
});

test("llm: a real adapter in prod needs LLM_MODEL and LLM_API_KEY, reaches its host, and starts when both are set", () => {
  const prod = { ...profiles.prod, adapters: { ...profiles.prod.adapters, llm: "anthropic" }, allowedHosts: ["api.paystack.co", "api.anthropic.com"] };
  const env = { APP_ENV: "prod", DATABASE_PATH: join(tmp, "llm-prod.db"), STORAGE_PATH: join(tmp, "llm-prod-files"), PAYSTACK_SECRET_KEY: "k" };
  const none = problemsOf(compose({ env, profiles: { ...set, prod } })).join();
  assert.match(none, /uses anthropic, so LLM_MODEL must be set/);
  assert.match(none, /uses anthropic, so LLM_API_KEY must be set/);
  const ok = compose({ env: { ...env, LLM_MODEL: "claude-haiku-test", LLM_API_KEY: "sk-ant-x" }, profiles: { ...set, prod } });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  if (ok.ok) assert.equal(ok.value.ports.llm.name, "anthropic");
  const noHost = problemsOf(compose({ env: { ...env, LLM_MODEL: "m", LLM_API_KEY: "k" }, profiles: { ...set, prod: { ...prod, allowedHosts: ["api.paystack.co"] } } }));
  assert.match(noHost.join(), /llm adapter "anthropic" reaches api\.anthropic\.com, which profile prod does not allow/);
});

test("llm abilities: by default a plain call works and chat, media and tools are refused before any call", async () => {
  const r = compose({ env: { APP_ENV: "local" }, profiles: set });
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) return;
  const { llm } = r.value.ports;
  assert.equal((await llm.complete({ prompt: "hi", maxOutputTokens: 10 })).ok, true);
  const chat = await llm.complete({ messages: [{ role: "user", parts: [{ kind: "text", text: "hi" }] }], maxOutputTokens: 10 });
  assert.deepEqual(!chat.ok && [chat.error.kind, chat.error.message], ["forbidden", 'the "chat" ability is off for this app']);
  const image = await llm.generateImage({ prompt: "a cat" });
  assert.equal(!image.ok && image.error.kind, "forbidden");
});

test("llm abilities: a profile that turns abilities on gets them", async () => {
  const local = { ...testLocal, llm: { abilities: ["text", "json", "chat", "mediaIn", "mediaOut"] } };
  const r = compose({ env: { APP_ENV: "local" }, profiles: { ...set, local } });
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) return;
  const { llm } = r.value.ports;
  const chat = await llm.complete({ messages: [{ role: "user", parts: [{ kind: "text", text: "hi" }] }], maxOutputTokens: 10 });
  assert.equal(chat.ok, true);
  assert.equal((await llm.generateImage({ prompt: "a cat" })).ok, true);
});

test("llm abilities: mediaOut with an adapter that makes no images stops startup, and so does a missing image model", () => {
  const prodWith = (llm: string, abilities: string[], hosts: string[]) => ({ ...profiles.prod, adapters: { ...profiles.prod.adapters, llm }, llm: { abilities }, allowedHosts: ["api.paystack.co", ...hosts] });
  const env = { APP_ENV: "prod", DATABASE_PATH: join(tmp, "ab-prod.db"), STORAGE_PATH: join(tmp, "ab-prod-files"), PAYSTACK_SECRET_KEY: "k", LLM_MODEL: "m", LLM_API_KEY: "key" };
  const anthropic = problemsOf(compose({ env: { ...env, LLM_IMAGE_MODEL: "img" }, profiles: { ...set, prod: prodWith("anthropic", ["text", "json", "mediaOut"], ["api.anthropic.com"]) } })).join();
  assert.match(anthropic, /turns on mediaOut, but the anthropic adapter makes no images/);
  assert.doesNotMatch(anthropic, /LLM_IMAGE_MODEL is not set/);
  const noModel = problemsOf(compose({ env, profiles: { ...set, prod: prodWith("openai", ["text", "json", "mediaOut"], ["api.openai.com"]) } })).join();
  assert.match(noModel, /turns on mediaOut, but the openai adapter makes no images \(LLM_IMAGE_MODEL is not set\)/);
  const fine = compose({ env: { ...env, LLM_IMAGE_MODEL: "img" }, profiles: { ...set, prod: prodWith("openai", ["text", "json", "mediaOut"], ["api.openai.com"]) } });
  assert.equal(fine.ok, true, JSON.stringify(fine));
  if (fine.ok) assert.deepEqual(fine.value.ports.llm.produces, ["text", "image"]);
});

test("llm abilities: the key never appears in an ability problem", () => {
  const prod = { ...profiles.prod, adapters: { ...profiles.prod.adapters, llm: "anthropic" }, llm: { abilities: ["text", "mediaOut"] }, allowedHosts: ["api.paystack.co", "api.anthropic.com"] };
  const env = { APP_ENV: "prod", DATABASE_PATH: join(tmp, "ab2-prod.db"), STORAGE_PATH: join(tmp, "ab2-prod-files"), PAYSTACK_SECRET_KEY: "k", LLM_MODEL: "m", LLM_API_KEY: "sk-secret-key" };
  assert.doesNotMatch(problemsOf(compose({ env, profiles: { ...set, prod } })).join(), /sk-secret-key/);
});

test("llm: the missing-setting problems never contain the key", () => {
  const prod = { ...profiles.prod, adapters: { ...profiles.prod.adapters, llm: "gemini" }, allowedHosts: ["api.paystack.co", "generativelanguage.googleapis.com"] };
  const env = { APP_ENV: "prod", DATABASE_PATH: join(tmp, "llm-gem.db"), STORAGE_PATH: join(tmp, "llm-gem-files"), PAYSTACK_SECRET_KEY: "k", LLM_API_KEY: "AIza-secret", LLM_MODEL: "bad model/name" };
  const problems = problemsOf(compose({ env, profiles: { ...set, prod } })).join();
  assert.match(problems, /could not build the adapters/);
  assert.doesNotMatch(problems, /AIza-secret/);
});

// ---- alerts (spec reporter-alerts) -------------------------------------------------

const alertEnv = (extra: Record<string, string> = {}) => ({
  APP_ENV: "prod",
  DATABASE_PATH: join(tmp, "alerts.db"),
  STORAGE_PATH: join(tmp, "alerts-files"),
  PAYSTACK_SECRET_KEY: "sk_test_x",
  ...extra,
});
const TG = { ALERT_TELEGRAM_TOKEN: "123456789:AAHfakeFAKEfakeFAKEfakeFAKEfake_123", ALERT_TELEGRAM_CHAT_ID: "-100123" };

test("alerts: none by default, so the profile's reporter is used as it is", () => {
  const r = compose({ env: alertEnv() });
  assert.equal(r.ok, true, JSON.stringify(r));
  if (r.ok) assert.deepEqual(r.value.profile.alerts, []);
});

test("alerts: telegram needs its host; without its two settings it is left out with a warning", () => {
  const prod = { ...profiles.prod, alerts: ["telegram"], allowedHosts: ["api.paystack.co"] };
  const problems = problemsOf(compose({ env: alertEnv(), profiles: { ...set, prod } }));
  assert.deepEqual(problems, ['alert adapter "telegram" reaches api.telegram.org, which profile prod does not allow']);
  const hostOk = { ...prod, allowedHosts: ["api.paystack.co", "api.telegram.org"] };
  const unset = compose({ env: alertEnv(), profiles: { ...set, prod: hostOk } });
  assert.equal(unset.ok, true, JSON.stringify(unset));
  if (unset.ok) assert.deepEqual(unset.value.warnings, ["profile prod sends telegram alerts, but ALERT_TELEGRAM_TOKEN and ALERT_TELEGRAM_CHAT_ID are not set: telegram alerts are off for this run"]);
  const half = compose({ env: alertEnv({ ALERT_TELEGRAM_CHAT_ID: "-100" }), profiles: { ...set, prod: hostOk } });
  if (half.ok) assert.deepEqual(half.value.warnings, ["profile prod sends telegram alerts, but ALERT_TELEGRAM_TOKEN is not set: telegram alerts are off for this run"]);
  const allowed = { ...prod, allowedHosts: ["api.paystack.co", "api.telegram.org"] };
  const ok = compose({ env: alertEnv(TG), profiles: { ...set, prod: allowed } });
  assert.equal(ok.ok, true, JSON.stringify(ok));
});

test("alerts: webhook needs an https URL whose host the profile allows", () => {
  const prod = { ...profiles.prod, alerts: ["webhook"], allowedHosts: ["api.paystack.co", "hooks.example.com"] };
  const run = (url?: string) => problemsOf(compose({ env: alertEnv(url === undefined ? {} : { ALERT_WEBHOOK_URL: url }), profiles: { ...set, prod } })).join();
  const unset = compose({ env: alertEnv(), profiles: { ...set, prod } });
  assert.equal(unset.ok, true, JSON.stringify(unset));
  if (unset.ok) assert.match(unset.value.warnings.join(), /ALERT_WEBHOOK_URL is not set: webhook alerts are off for this run/);
  assert.match(run("http://hooks.example.com/x"), /must use https/);
  assert.match(run("not a url"), /not a valid URL/);
  assert.match(run("https://elsewhere.example.org/x"), /alert adapter "webhook" reaches elsewhere\.example\.org, which profile prod does not allow/);
  assert.equal(run("https://hooks.example.com/x"), "");
});

test("alerts: the problems never contain a token, URL path or secret", () => {
  const prod = { ...profiles.prod, alerts: ["telegram", "webhook"], allowedHosts: ["api.paystack.co"] };
  const text = problemsOf(compose({ env: alertEnv({ ...TG, ALERT_WEBHOOK_URL: "https://hooks.example.com/T0ken-path", ALERT_WEBHOOK_SECRET: "whsec_abcdefgh" }), profiles: { ...set, prod } })).join();
  assert.equal(text.includes("AAHfake"), false);
  assert.equal(text.includes("T0ken-path"), false);
  assert.equal(text.includes("whsec_"), false);
});

test("alerts: a report goes to the profile's reporter and to every alert adapter", async () => {
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    sent.push(new URL(url).host);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const prod = { ...profiles.prod, alerts: ["telegram", "webhook"], allowedHosts: ["api.paystack.co", "api.telegram.org", "hooks.example.com"] };
    const r = compose({ env: alertEnv({ ...TG, ALERT_WEBHOOK_URL: "https://hooks.example.com/x" }), profiles: { ...set, prod } });
    assert.equal(r.ok, true, JSON.stringify(r));
    if (!r.ok) return;
    const { makeError } = await import("../lib/result.ts");
    r.value.ports.reporter.report(makeError("unexpected", "a.b.c", "s", "m"), { strip: "x.y", stripId: "s", env: "prod" });
    await r.value.ports.reporter.flush(1000);
    assert.deepEqual(sent.sort(), ["api.telegram.org", "hooks.example.com"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("alerts: an adapter left out for missing settings sends nothing, and the others still send", async () => {
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    sent.push(new URL(url).host);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const prod = { ...profiles.prod, alerts: ["telegram", "webhook"], allowedHosts: ["api.paystack.co", "api.telegram.org", "hooks.example.com"] };
    const r = compose({ env: alertEnv({ ALERT_WEBHOOK_URL: "https://hooks.example.com/x" }), profiles: { ...set, prod } });
    assert.equal(r.ok, true, JSON.stringify(r));
    if (!r.ok) return;
    assert.equal(r.value.warnings.length, 1);
    const { makeError } = await import("../lib/result.ts");
    r.value.ports.reporter.report(makeError("unexpected", "a.b.c", "s", "m"), { strip: "x.y", stripId: "s", env: "prod" });
    await r.value.ports.reporter.flush(1000);
    assert.deepEqual(sent, ["hooks.example.com"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("alerts: no warnings when nothing is left out", () => {
  const r = compose({ env: alertEnv() });
  if (r.ok) assert.deepEqual(r.value.warnings, []);
});
