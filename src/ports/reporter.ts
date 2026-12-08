// ErrorReporter port: sends unexpected failures to an error-tracking service (requirement 12).
//
// Semantics:
// - `report()` is synchronous, returns nothing and never throws. Telemetry must not fail a step or a strip.
// - `flush(timeoutMs)` resolves when every send in flight has finished, or after timeoutMs. It never rejects. A
//   short-lived script (a scheduled job, a CLI) awaits it before `process.exit`, or an alert can be cut off.
// - The runner reports once per strip run, when the final error is `internal` and of kind unexpected, upstream or
//   network (`shouldReport`). User errors and expected outcomes (not_found, conflict, validation, ...) are only logged.
//   It passes the strip's input as `context.input`, except for a `sensitive` strip.
// - `shouldReport` is the runner's rule, not the adapters'. Every adapter sends whatever it is given, so app code can
//   report an error the runner would skip (for example a `rate_limited` that stopped a job) by calling `report` itself.
// - The profile decides the adapter. Outside prod it is `none` or `memory` (profile gating, requirement 14).
//
// Adapters: none (drops reports), memory (keeps them for tests), log (one Logger entry, so redaction applies),
// telegram and webhook (send an alert; turned on with the profile's `alerts` list, spec reporter-alerts).
// Planned adapters (not built): a hosted error-tracking service (Sentry or similar).

import type { StepError } from "../lib/result.ts";

export type ReportContext = {
  strip: string;
  stripId: string;
  env: string;
  /** Extra facts for an alert: job, page, source. Short scalars only. Sending adapters scrub them like the message. */
  details?: Record<string, string | number | boolean>;
  /** The input that led to the error. Any value. Sending adapters turn it into scrubbed, capped text. */
  input?: unknown;
};

export interface ErrorReporter {
  report(error: StepError, context: ReportContext): void;
  /** Resolves when every send in flight has finished, or after timeoutMs. Never rejects. */
  flush(timeoutMs: number): Promise<void>;
}

const REPORTED_KINDS: ReadonlySet<string> = new Set(["unexpected", "upstream", "network"]);

/** True for internal errors of a kind that means something is broken, not that a user or a record was wrong. */
export function shouldReport(error: StepError): boolean {
  return error.audience === "internal" && REPORTED_KINDS.has(error.kind);
}
