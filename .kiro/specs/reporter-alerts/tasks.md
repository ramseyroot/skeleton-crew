---
created: 2026-12-08
updated: 2026-12-08
---

# Tasks: Reporter Alerts

All tasks run one at a time, in order, by the main agent. Each task runs only its own test files plus `tsc --noEmit`. The full check runs once, in task 8. Each task ends with one commit named `task(reporter-alerts/<id>): <title>` and a row in `progress.md`.

- [x] 1. Change the port, the three existing adapters and the strip runner
  - Mode: sequential
  - Writes: src/ports/reporter.ts, src/adapters/reporter/none/index.ts, src/adapters/reporter/memory/index.ts, src/adapters/reporter/log/index.ts, src/lib/strip.ts, tests/lib/strip.test.ts, src/test-utils/ports.ts, src/adapters/reporter/none/none.test.ts
  - Notes: `flush(timeoutMs)`, `details` and `input` on `ReportContext`; port comment on reporting on purpose. `none`, `memory`, `log` get a `flush` that resolves at once; `memory` keeps `details` and `input`. `runStrip` passes `input` unless the strip is `sensitive`. `src/test-utils/ports.ts` only if needed. Test: `node --test tests/lib/strip.test.ts src/adapters/reporter/*/*.test.ts`. Requirements 1.1, 1.2, 4.6.
- [x] 2. Add the shared alert module and the fan-out
  - Mode: sequential
  - Writes: src/adapters/reporter/alert.ts, src/adapters/reporter/alert.test.ts, src/adapters/reporter/fanout.ts, src/adapters/reporter/fanout.test.ts
  - Notes: `buildAlert`, `scrub`, `inputText`, flood control, `createSender` with in-flight tracking, one retry and `flush`. Table-driven scrub tests, including texts that must pass unchanged. Fan-out: one failing reporter does not stop the others. Test: `node --test src/adapters/reporter/alert.test.ts src/adapters/reporter/fanout.test.ts`. Requirements 4.1 to 4.5, design 4.
- [x] 3. Add the telegram adapter
  - Mode: sequential
  - Writes: src/adapters/reporter/telegram/index.ts, src/adapters/reporter/telegram/errors.ts, src/adapters/reporter/telegram/telegram.test.ts, src/adapters/reporter/telegram/fixtures/**
  - Notes: `sendMessage`, plain text, under 4,096 characters. Recorded answers 200, 400, 401, 429 with `retry_after`, 500, timeout. Token never in a log line. Test: `node --test src/adapters/reporter/telegram/telegram.test.ts`. Requirement 2.
- [x] 4. Add the webhook adapter
  - Mode: sequential
  - Writes: src/adapters/reporter/webhook/index.ts, src/adapters/reporter/webhook/errors.ts, src/adapters/reporter/webhook/webhook.test.ts, src/adapters/reporter/webhook/fixtures/**
  - Notes: POST the `Alert` JSON; `x-alert-signature: sha256=<HMAC>` when the secret is set; `https` only, except localhost. Test: `node --test src/adapters/reporter/webhook/webhook.test.ts`. Requirement 3.
- [x] 5. Extend the contract suite and run it on all five adapters
  - Mode: sequential
  - Writes: src/adapters/reporter/contract.test.ts, src/adapters/reporter/none/none.test.ts, src/adapters/reporter/memory/memory.test.ts, src/adapters/reporter/log/log.test.ts, src/adapters/reporter/telegram/telegram.contract.test.ts, src/adapters/reporter/webhook/webhook.contract.test.ts
  - Notes: `flush` idle and after reports; `flush` within its timeout when a send hangs; every error kind accepted; `details` and `input` kept, scrubbed and capped. Existing adapter tests change only if the harness needs it. Test: `node --test src/adapters/reporter/**/*.test.ts`. Requirement 1.4.
- [ ] 6. Wire alerts into the config
  - Mode: sequential
  - Writes: src/config/registry.ts, src/config/profiles.ts, src/config/compose.ts, src/config/profiles.test.ts, src/config/compose.test.ts
  - Notes: the `alerts` field (default `[]`) and its gating; two registry entries with hosts; four settings; missing-setting and webhook-host checks; host loop over `alerts`; fan-out when `alerts` is not empty. Test: `node --test src/config/profiles.test.ts src/config/compose.test.ts`. Requirement 5.1 to 5.4.
- [ ] 7. Update the docs and the protected config line
  - Mode: sequential
  - Writes: docs/provider-ports.md, docs/environments.md, README.md, conformance.config.json
  - Notes: protected file, approved by the user on 2026-12-08: `prodSecretNames` gets `ALERT_TELEGRAM_TOKEN`, `ALERT_WEBHOOK_URL`, `ALERT_WEBHOOK_SECRET`. Docs as in design section 7. Requirement 5.5.
- [ ] 8. Run the full check and finish
  - Mode: sequential
  - Writes: .kiro/specs/reporter-alerts/progress.md
  - Notes: `pnpm check` (conformance, `tsc --noEmit`, all tests). Fix every item. Then set the change plan to `done` in its own commit after the user reviews.
