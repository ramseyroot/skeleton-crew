// Joins the profile's reporter with the sending adapters in its `alerts` list (spec reporter-alerts, design 3.4).
// A helper, not a selectable adapter. One reporter that throws or never settles does not stop the others.

import type { ErrorReporter } from "../../ports/reporter.ts";
import { flushAll } from "./alert.ts";

export function createFanoutReporter(reporters: readonly ErrorReporter[]): ErrorReporter {
  if (reporters.length === 1) return reporters[0]!;
  return {
    report(error, context) {
      for (const r of reporters) {
        try {
          r.report(error, context);
        } catch {
          // Telemetry never fails its caller.
        }
      }
    },
    flush(timeoutMs) {
      const each = reporters.map((r) => {
        try {
          return r.flush(timeoutMs).catch(() => {});
        } catch {
          return Promise.resolve();
        }
      });
      return flushAll(each, timeoutMs);
    },
  };
}
