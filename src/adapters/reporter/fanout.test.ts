import assert from "node:assert/strict";
import { test } from "node:test";
import { makeError } from "../../lib/result.ts";
import type { ErrorReporter } from "../../ports/reporter.ts";
import { createFanoutReporter } from "./fanout.ts";
import { createMemoryReporter } from "./memory/index.ts";

const boom = makeError("unexpected", "a.b.c", "s", "m");
const context = { strip: "x.y", stripId: "s", env: "prod" };

test("fanout: one reporter is returned as it is", () => {
  const only = createMemoryReporter();
  assert.equal(createFanoutReporter([only]), only);
});

test("fanout: each report reaches every reporter, even when one throws", () => {
  const a = createMemoryReporter();
  const b = createMemoryReporter();
  const broken: ErrorReporter = { report: () => { throw new Error("down"); }, flush: () => Promise.resolve() };
  const fan = createFanoutReporter([a, broken, b]);
  assert.doesNotThrow(() => fan.report(boom, context));
  assert.equal(a.reports.length, 1);
  assert.equal(b.reports.length, 1);
});

test("fanout: flush waits for every reporter, and resolves within its timeout when one hangs or fails", async () => {
  let slowDone = false;
  const slow: ErrorReporter = { report: () => {}, flush: () => new Promise((r) => setTimeout(() => { slowDone = true; r(); }, 20)) };
  await createFanoutReporter([slow, createMemoryReporter()]).flush(1000);
  assert.equal(slowDone, true);

  const hang: ErrorReporter = { report: () => {}, flush: () => new Promise(() => {}) };
  const fails: ErrorReporter = { report: () => {}, flush: () => Promise.reject(new Error("x")) };
  const throws: ErrorReporter = { report: () => {}, flush: () => { throw new Error("y"); } };
  const started = Date.now();
  await createFanoutReporter([hang, fails, throws]).flush(30);
  assert.ok(Date.now() - started < 1000);
});
