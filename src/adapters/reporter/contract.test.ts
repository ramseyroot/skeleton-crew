// Contract suite for the ErrorReporter port. `observed` is missing for adapters that keep nothing (none).
// Sending adapters (telegram, webhook) are observed through a stand-in fetch, so every test awaits `flush` before it
// reads `observed`. `makeHanging` gives such an adapter whose sends never finish, to check `flush` keeps its timeout.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ErrorKind } from "../../lib/result.ts";
import { makeError } from "../../lib/result.ts";
import type { ErrorReporter } from "../../ports/reporter.ts";
import { shouldReport } from "../../ports/reporter.ts";

export type Observed = {
  kind: string;
  step: string;
  stripId: string;
  strip: string;
  message?: string;
  details?: Record<string, string | number | boolean>;
  /** The input as the adapter keeps it, as text. */
  input?: string;
};
export type ReporterHarness = { reporter: ErrorReporter; observed?: () => Observed[] };
export type MakeReporter = (env: string) => ReporterHarness;
export type ContractOptions = {
  redactsInProd?: boolean;
  /** A sending adapter: it scrubs and caps the message and the input it keeps. */
  sends?: boolean;
  /** For sending adapters: one whose sends never finish. */
  makeHanging?: () => ReporterHarness;
};

const ALL_KINDS: ErrorKind[] = ["validation", "not_found", "conflict", "unauthorized", "forbidden", "rate_limited", "network", "upstream", "unexpected"];

const boom = makeError("unexpected", "db.user.setDisplayName", "strip-7", "connection string postgres://secret");
const context = { strip: "profile.save", stripId: "strip-7", env: "local" };

export function runReporterContract(name: string, make: MakeReporter, options: ContractOptions = {}): void {
  test(`${name}: report returns nothing and never throws, whatever it is given`, () => {
    const { reporter } = make("local");
    assert.equal(reporter.report(boom, context), undefined);
    assert.doesNotThrow(() => reporter.report(makeError("network", "", "", ""), { strip: "", stripId: "", env: "" }));
    assert.doesNotThrow(() => reporter.report(makeError("upstream", "a.b.c", "s", "x".repeat(100_000)), context));
    assert.doesNotThrow(() => reporter.report(null as never, null as never));
  });

  test(`${name}: what it keeps names the kind, step, strip and reference`, async (t) => {
    const { reporter, observed } = make("local");
    if (!observed) return t.skip("this adapter keeps nothing");
    reporter.report(boom, context);
    await reporter.flush(1000);
    assert.deepEqual(observed().map(({ kind, step, stripId, strip }) => ({ kind, step, stripId, strip })), [
      { kind: "unexpected", step: "db.user.setDisplayName", stripId: "strip-7", strip: "profile.save" },
    ]);
  });

  test(`${name}: one entry per report, in order`, async (t) => {
    const { reporter, observed } = make("local");
    if (!observed) return t.skip("this adapter keeps nothing");
    reporter.report(boom, context);
    reporter.report(makeError("upstream", "api.pay.charge", "strip-8", "502"), { ...context, stripId: "strip-8" });
    await reporter.flush(1000);
    assert.deepEqual(observed().map((o) => o.kind), ["unexpected", "upstream"]);
  });

  test(`${name}: flush resolves when idle and after reports, and never rejects`, async () => {
    const { reporter } = make("local");
    await reporter.flush(1000);
    reporter.report(boom, context);
    await reporter.flush(1000);
    await reporter.flush(0);
    await reporter.flush(Number.NaN);
  });

  test(`${name}: every error kind is accepted, so app code can report what the runner would skip`, async (t) => {
    const { reporter, observed } = make("local");
    for (const [i, kind] of ALL_KINDS.entries()) {
      assert.doesNotThrow(() => reporter.report(makeError(kind, `a.b.k${i}`, "s", "m"), context), kind);
    }
    await reporter.flush(1000);
    if (!observed) return t.skip("this adapter keeps nothing");
    assert.deepEqual(observed().map((o) => o.kind), ALL_KINDS);
  });

  test(`${name}: details reach what it keeps`, async (t) => {
    const { reporter, observed } = make("local");
    if (!observed) return t.skip("this adapter keeps nothing");
    reporter.report(boom, { ...context, details: { job: "fill", start: 300, last: true } });
    await reporter.flush(1000);
    const [entry] = observed();
    assert.equal(entry?.details?.job, "fill");
    assert.equal(entry?.details?.start, 300);
    assert.equal(entry?.details?.last, true);
  });

  if (options.sends) {
    test(`${name}: the message and the input are kept, scrubbed and capped`, async () => {
      const { reporter, observed } = make("prod");
      const secretUrl = "postgres://admin:hunter2@db.local/app";
      reporter.report(makeError("unexpected", "db.x.y", "s", `failed at ${secretUrl} ${"m".repeat(3000)}`), {
        ...context,
        env: "prod",
        input: { regNo: "A4-1234", password: "hunter2", rows: "r".repeat(3000) },
      });
      await reporter.flush(1000);
      const [entry] = observed!();
      assert.ok(entry?.message?.startsWith("failed at postgres://[secret]@db.local/app"), String(entry?.message));
      assert.equal(entry?.message?.length, 1500);
      assert.ok(entry?.input?.includes("A4-1234"), String(entry?.input));
      assert.equal(entry?.input?.includes("hunter2"), false);
      assert.equal(entry?.input?.length, 1000);
    });

    test(`${name}: flush keeps its timeout when a send never finishes`, async () => {
      const { reporter } = options.makeHanging!();
      reporter.report(boom, context);
      const started = Date.now();
      await reporter.flush(50);
      assert.ok(Date.now() - started < 1000);
    });
  }

  if (options.redactsInProd) {
    test(`${name}: in prod the message text is dropped and the kind stays`, async (t) => {
      const { reporter, observed } = make("prod");
      if (!observed) return t.skip("this adapter keeps nothing");
      reporter.report(boom, { ...context, env: "prod" });
      await reporter.flush(1000);
      const [entry] = observed();
      assert.equal(entry?.kind, "unexpected");
      assert.equal(entry?.message, undefined);
      assert.equal(JSON.stringify(entry).includes("secret"), false);
    });
  }
}

export function reportedKindsCases(): void {
  test("shouldReport: only internal errors of kinds that mean something is broken", () => {
    for (const kind of ["unexpected", "upstream", "network"] as const) {
      assert.equal(shouldReport(makeError(kind, "a.b.c", "s", "m")), true, kind);
    }
    for (const kind of ["not_found", "conflict", "validation", "forbidden", "unauthorized", "rate_limited"] as const) {
      assert.equal(shouldReport(makeError(kind, "a.b.c", "s", "m")), false, kind);
    }
    assert.equal(shouldReport(makeError("network", "a.b.c", "s", "m", { audience: "user", userMessage: "Try again" })), false);
  });
}
