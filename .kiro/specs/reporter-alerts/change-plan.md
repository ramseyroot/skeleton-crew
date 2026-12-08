---
status: active
created: 2026-12-08
updated: 2026-12-08
---

# Change Plan: Reporter Alerts

The catalog (`docs/generated/catalog.md`) was read. This spec adds two reporter adapters, a shared alert module and a fan-out helper, and changes the `ErrorReporter` port. It creates no strip and no step, and changes none.

## Strips in this spec

None.

## Steps

| Step | Action | Used by (this spec) | Affected strips | Reason | Distinct from |
|---|---|---|---|---|---|

No step is created, reused or modified, so there is no shared new step and no near-duplicate to explain.

## Existing files to edit

Existing files in the guarded folders (`src/features`, `src/shared`, `src/ports`, `src/adapters`, `src/lib`):

| File | Task | Reason |
|---|---|---|
| src/ports/reporter.ts | 1 | `flush(timeoutMs)`, optional `details` on `ReportContext`, comment on reporting on purpose |
| src/adapters/reporter/none/index.ts | 1 | `flush` that resolves at once |
| src/adapters/reporter/memory/index.ts | 1 | `flush` that resolves at once; keeps `details` |
| src/adapters/reporter/log/index.ts | 1 | `flush` that resolves at once; logs `details` |
| src/lib/strip.ts | 1 | Pass the strip's input as `context.input` when reporting, none for a `sensitive` strip (D13) |
| src/adapters/reporter/contract.test.ts | 5 | Tests for `flush`, every error kind and `details`; optional `fetch` stand-in in the harness |
| src/adapters/reporter/none/none.test.ts | 5 | Only if the harness change needs it |
| src/adapters/reporter/memory/memory.test.ts | 5 | Only if the harness change needs it |
| src/adapters/reporter/log/log.test.ts | 5 | Only if the harness change needs it |

Existing files outside the guarded folders:

| File | Task | Reason |
|---|---|---|
| src/test-utils/ports.ts | 1 | Only if the memory reporter's new shape needs it |
| tests/lib/strip.test.ts | 1 | The hand-built reporter at line 414 needs `flush` to typecheck; new cases for the input passed with reports |
| src/config/registry.ts | 6 | `telegram` and `webhook` entries with their hosts; four alert settings in `Settings` |
| src/config/profiles.ts | 6 | The `alerts` field, default `[]`; gating: `local` and `dev` must have `alerts: []` |
| src/config/compose.ts | 6 | Read the four variables; missing-setting and webhook-host checks; host loop over `alerts`; fan-out |
| src/config/profiles.test.ts | 6 | New cases for `alerts` and its gating |
| src/config/compose.test.ts | 6 | New cases for the startup checks and the fan-out |
| docs/provider-ports.md | 7 | Reporter section: the two adapters, variables, alert JSON, signature, `flush` in scripts |
| docs/environments.md | 7 | The `alerts` field and its gating |
| README.md | 7 | Status table: alerting built (Telegram, webhook) |

## New files

| Task | Files |
|---|---|
| 2 | `src/adapters/reporter/alert.ts`, `src/adapters/reporter/alert.test.ts` (build, scrub, flood control, sender, flush) |
| 2 | `src/adapters/reporter/fanout.ts`, `src/adapters/reporter/fanout.test.ts` |
| 3 | `src/adapters/reporter/telegram/index.ts`, `errors.ts`, `telegram.test.ts`, `fixtures/**` |
| 4 | `src/adapters/reporter/webhook/index.ts`, `errors.ts`, `webhook.test.ts`, `fixtures/**` |
| 5 | `src/adapters/reporter/telegram/telegram.contract.test.ts`, `src/adapters/reporter/webhook/webhook.contract.test.ts` |

## Protected files (need the user's unlock)

| File | Task | Reason |
|---|---|---|
| conformance.config.json | 7 | `prodSecretNames` gets `ALERT_TELEGRAM_TOKEN`, `ALERT_WEBHOOK_URL` and `ALERT_WEBHOOK_SECRET`, so the checker treats them as secrets like `PAYSTACK_SECRET_KEY`. Optional: the spec works without it, but the new secrets would not be guarded |

## Affected strip tests

None: no step or strip changes. The strip runner now also passes the strip's input to `report`; that is tested in `tests/lib/strip.test.ts`, and no strip's own behaviour changes.
