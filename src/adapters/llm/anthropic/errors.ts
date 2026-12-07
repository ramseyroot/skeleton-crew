// The error table of the Anthropic adapter: HTTP status to ErrorKind (llm-text design, decision 10). The table is data,
// so a test can check every row. Timeouts and unreachable hosts are mapped to a retryable `network` error by
// fetchWithTimeout in ../shared.ts. A reply that cannot be read is `upstream`, not retryable.

import { createErrorMap } from "../../../lib/error-map.ts";
import type { ErrorKind } from "../../../lib/result.ts";

export const errorMap = createErrorMap([]);

export type StatusRow = { name: string; statuses: readonly number[]; kind: ErrorKind; retryable: boolean };

export const STATUS_TABLE: readonly StatusRow[] = [
  { name: "bad key or no permission", statuses: [401, 403], kind: "unauthorized", retryable: false },
  { name: "bad request", statuses: [400, 413, 422], kind: "validation", retryable: false },
  { name: "rate limited", statuses: [429], kind: "rate_limited", retryable: true },
  { name: "provider down or overloaded", statuses: [500, 502, 503, 504, 529], kind: "upstream", retryable: true },
];

export function kindForStatus(status: number): { kind: ErrorKind; retryable: boolean } {
  const row = STATUS_TABLE.find((r) => r.statuses.includes(status));
  return row ? { kind: row.kind, retryable: row.retryable } : { kind: "unexpected", retryable: false };
}
