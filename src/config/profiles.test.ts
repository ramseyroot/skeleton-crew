import assert from "node:assert/strict";
import { test } from "node:test";
import { ABILITIES } from "../ports/llm.ts";
import { LLM_ABILITIES, crossProfileProblems, profileSchema, profiles } from "./profiles.ts";
import type { Profile } from "./profiles.ts";

const parsed = (name: keyof typeof profiles): Profile => profileSchema.parse(profiles[name]);

test("local, dev and prod all parse with the schema", () => {
  for (const name of ["local", "dev", "prod"] as const) {
    const r = profileSchema.safeParse(profiles[name]);
    assert.equal(r.success, true, `${name}: ${r.success ? "" : r.error.message}`);
    assert.equal(profiles[name].env, name);
  }
});

test("the shipped profiles are consistent with each other", () => {
  const all = { local: parsed("local"), dev: parsed("dev"), prod: parsed("prod") };
  assert.deepEqual(crossProfileProblems(all), []);
  assert.deepEqual(all.local.allowedHosts, ["localhost", "127.0.0.1"]);
});

test("the schema rejects unknown fields, unknown adapters and missing parts", () => {
  assert.equal(profileSchema.safeParse({ ...profiles.local, extra: 1 }).success, false);
  assert.equal(profileSchema.safeParse({ ...profiles.local, adapters: { ...profiles.local.adapters, cache: "kv" } }).success, false);
  const { env: _env, ...noEnv } = profiles.dev;
  assert.equal(profileSchema.safeParse(noEnv).success, false);
});

test("outside local, the clock must be the system clock and ids must be uuids", () => {
  const dev = { ...profiles.dev, adapters: { ...profiles.dev.adapters, clock: "fixed", ids: "sequence" } };
  const r = profileSchema.safeParse(dev);
  assert.equal(r.success, false);
  if (!r.success) assert.equal(r.error.issues.length, 2);
  assert.equal(profileSchema.safeParse({ ...profiles.local, adapters: { ...profiles.local.adapters, clock: "fixed" } }).success, true);
});

test("prod must not keep its database or files in memory", () => {
  const prod = { ...profiles.prod, adapters: { ...profiles.prod.adapters, database: "memory", storage: "memory" } };
  const r = profileSchema.safeParse(prod);
  assert.equal(r.success, false);
  if (!r.success) assert.equal(r.error.issues.length, 2);
  assert.equal(profileSchema.safeParse({ ...profiles.dev, adapters: { ...profiles.dev.adapters, database: "memory" } }).success, true);
});

test("cross-profile problems: non-local host in local, prod host in dev, shared paths", () => {
  const base = { local: parsed("local"), dev: parsed("dev"), prod: parsed("prod") };
  const withHosts = {
    ...base,
    local: { ...base.local, allowedHosts: ["localhost", "db.example.com"] },
    dev: { ...base.dev, allowedHosts: ["api.shop.com"] },
    prod: { ...base.prod, allowedHosts: ["api.shop.com"] },
  };
  const problems = crossProfileProblems(withHosts);
  assert.equal(problems.some((p) => /local may only allow local hosts.*db\.example\.com/.test(p)), true);
  assert.equal(problems.some((p) => /dev lists production host.*api\.shop\.com/.test(p)), true);

  const shared = crossProfileProblems({ ...base, dev: { ...base.dev, paths: { database: base.local.paths.database! } } });
  assert.equal(shared.some((p) => /share the database path/.test(p)), true);
});

test("gating: local and dev send nothing to tracking, so reporter and metrics must be none or memory", () => {
  for (const name of ["local", "dev"] as const) {
    for (const port of ["reporter", "metrics"] as const) {
      const bad = { ...profiles[name], adapters: { ...profiles[name].adapters, [port]: "log" } };
      const r = profileSchema.safeParse(bad);
      assert.equal(r.success, false, `${name} ${port} log`);
      if (!r.success) assert.match(r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(), new RegExp(`adapters\\.${port}: ${name} must not send`));
      const memory = { ...profiles[name], adapters: { ...profiles[name].adapters, [port]: "memory" } };
      assert.equal(profileSchema.safeParse(memory).success, true, `${name} ${port} memory`);
    }
  }
});

test("gating: prod must report, so reporter and metrics cannot be none", () => {
  const none = { ...profiles.prod, adapters: { ...profiles.prod.adapters, reporter: "none", metrics: "none" } };
  const r = profileSchema.safeParse(none);
  assert.equal(r.success, false);
  if (!r.success) {
    const text = r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    assert.match(text, /adapters\.reporter: prod must report/);
    assert.match(text, /adapters\.metrics: prod must report/);
  }
});

test("the shipped profiles: nothing is reported or measured outside prod, and prod uses the log adapters", () => {
  assert.deepEqual([profiles.local.adapters.reporter, profiles.local.adapters.metrics], ["none", "none"]);
  assert.deepEqual([profiles.dev.adapters.reporter, profiles.dev.adapters.metrics], ["none", "none"]);
  assert.deepEqual([profiles.prod.adapters.reporter, profiles.prod.adapters.metrics], ["log", "log"]);
});

test("platform gating: prod keeps nothing in memory and takes no fake payments, and other profiles never use paystack", () => {
  const prod = { ...profiles.prod, adapters: { ...profiles.prod.adapters, auth: "memory", limiter: "memory", payments: "fake" } };
  const r = profileSchema.safeParse(prod);
  assert.equal(r.success, false);
  if (!r.success) {
    const text = r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    assert.match(text, /adapters\.auth: prod must not keep accounts and sessions in memory/);
    assert.match(text, /adapters\.limiter: prod must not keep rate limit counters in memory/);
    assert.match(text, /adapters\.payments: prod must not use the fake payment provider/);
  }
  assert.equal(profileSchema.safeParse({ ...profiles.prod, adapters: { ...profiles.prod.adapters, payments: "none" } }).success, true);
  for (const name of ["local", "dev"] as const) {
    const bad = { ...profiles[name], adapters: { ...profiles[name].adapters, payments: "paystack" } };
    assert.equal(profileSchema.safeParse(bad).success, false, name);
    assert.equal(profileSchema.safeParse({ ...profiles[name], adapters: { ...profiles[name].adapters, auth: "memory", limiter: "database", payments: "none" } }).success, true, name);
  }
});

test("the shipped profiles: paystack and the database limiter in prod only, and prod allows only the Paystack host", () => {
  assert.deepEqual([profiles.local.adapters.payments, profiles.dev.adapters.payments, profiles.prod.adapters.payments], ["fake", "fake", "paystack"]);
  assert.deepEqual([profiles.local.adapters.limiter, profiles.dev.adapters.limiter, profiles.prod.adapters.limiter], ["memory", "memory", "database"]);
  assert.deepEqual(profiles.prod.allowedHosts, ["api.paystack.co"]);
  assert.deepEqual(crossProfileProblems({ local: parsed("local"), dev: parsed("dev"), prod: parsed("prod") }), []);
});

test("llm: local, dev and prod ship with the canned adapter, and only prod may name a real provider", () => {
  assert.deepEqual([profiles.local.adapters.llm, profiles.dev.adapters.llm, profiles.prod.adapters.llm], ["canned", "canned", "canned"]);
  for (const llm of ["anthropic", "openai", "gemini"] as const) {
    assert.equal(profileSchema.safeParse({ ...profiles.prod, adapters: { ...profiles.prod.adapters, llm } }).success, true, `prod ${llm}`);
    for (const name of ["local", "dev"] as const) {
      const r = profileSchema.safeParse({ ...profiles[name], adapters: { ...profiles[name].adapters, llm } });
      assert.equal(r.success, false, `${name} ${llm}`);
      assert.match(r.success ? "" : r.error.message, new RegExp(`${name} must not use ${llm}: use canned`));
    }
  }
  assert.equal(profileSchema.safeParse({ ...profiles.local, adapters: { ...profiles.local.adapters, llm: "other" } }).success, false);
});

test("llm abilities: the list matches the port, the default is text and json, and each profile may choose", () => {
  assert.deepEqual([...LLM_ABILITIES], [...ABILITIES]);
  for (const name of ["local", "dev", "prod"] as const) assert.deepEqual(parsed(name).llm.abilities, ["text", "json"]);
  const { llm: _llm, ...without } = profiles.local;
  const defaulted = profileSchema.safeParse(without);
  assert.deepEqual(defaulted.success && defaulted.data.llm.abilities, ["text", "json"]);
  const chosen = profileSchema.safeParse({ ...profiles.local, llm: { abilities: ["text", "json", "chat", "mediaIn"] } });
  assert.deepEqual(chosen.success && chosen.data.llm.abilities, ["text", "json", "chat", "mediaIn"]);
});

test("llm abilities: an unknown ability and an unknown field are refused", () => {
  assert.equal(profileSchema.safeParse({ ...profiles.local, llm: { abilities: ["text", "teleport"] } }).success, false);
  assert.equal(profileSchema.safeParse({ ...profiles.local, llm: { abilities: ["text"], extra: 1 } }).success, false);
});

test("alerts: local and dev never alert, prod may, and each adapter is listed once", () => {
  for (const name of ["local", "dev"] as const) {
    const r = profileSchema.safeParse({ ...profiles[name], alerts: ["telegram"] });
    assert.equal(r.success, false, name);
    if (!r.success) assert.match(r.error.message, /must not send alerts/);
  }
  assert.equal(profileSchema.safeParse({ ...profiles.prod, alerts: ["telegram", "webhook"] }).success, true);
  const twice = profileSchema.safeParse({ ...profiles.prod, alerts: ["telegram", "telegram"] });
  assert.equal(twice.success, false);
  assert.equal(profileSchema.safeParse({ ...profiles.prod, alerts: ["sentry"] }).success, false);
});

test("alerts: the shipped profiles send none, and a profile without the field gets []", () => {
  for (const name of ["local", "dev", "prod"] as const) assert.deepEqual(parsed(name).alerts, []);
  const { alerts: _alerts, ...without } = profiles.prod;
  assert.deepEqual(profileSchema.parse(without).alerts, []);
});
