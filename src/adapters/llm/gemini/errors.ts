// The error table of the Gemini adapter: HTTP status to ErrorKind (llm-text design, decision 10). The table is data,
// so a test can check every row. Timeouts and unreachable hosts are mapped to a retryable `network` error by
// fetchWithTimeout in ../shared.ts. A reply that cannot be read is `upstream`, not retryable.
//
// Limit: Gemini answers a bad API key with 400, the same status as a bad request. The adapter does not read the
// provider's error text, so a bad key shows as `validation`. The key is checked for being present at creation only.

import { createErrorMap } from "../../../lib/error-map.ts";
import type { ErrorKind } from "../../../lib/result.ts";

export const errorMap = createErrorMap([]);

export type StatusRow = { name: string; statuses: readonly number[]; kind: ErrorKind; retryable: boolean };

export const STATUS_TABLE: readonly StatusRow[] = [
  { name: "no permission", statuses: [401, 403], kind: "unauthorized", retryable: false },
  { name: "bad request", statuses: [400, 413, 422], kind: "validation", retryable: false },
  { name: "model not found", statuses: [404], kind: "not_found", retryable: false },
  { name: "rate limited", statuses: [429], kind: "rate_limited", retryable: true },
  { name: "provider down or overloaded", statuses: [500, 502, 503, 504], kind: "upstream", retryable: true },
];

export function kindForStatus(status: number): { kind: ErrorKind; retryable: boolean } {
  const row = STATUS_TABLE.find((r) => r.statuses.includes(status));
  return row ? { kind: row.kind, retryable: row.retryable } : { kind: "unexpected", retryable: false };
}
