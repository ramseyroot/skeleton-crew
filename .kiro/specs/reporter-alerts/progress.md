---
created: 2026-12-08
updated: 2026-12-08
---

# Progress: reporter-alerts

Append-only. Format and resume procedure: `docs/change-process.md`, section 7.

| When (UTC) | Task | State | Commit | Files | Next |
|---|---|---|---|---|---|
| 2026-12-08 10:16 | plan | done | fa62549 | change-plan.md set to active | Start task 1 |
| 2026-12-08 10:18 | 1 | started | | | Port: flush, details, input; flush on none, memory, log; runStrip passes input. none.test.ts moves from task 5 to task 1, because its key check breaks as soon as `flush` exists |
| 2026-12-08 10:18 | 1 | done | this | src/ports/reporter.ts, src/adapters/reporter/{none,memory,log}/index.ts, src/adapters/reporter/none/none.test.ts (its key list now has flush), src/lib/strip.ts, tests/lib/strip.test.ts (flush on the throwing reporter; the pinned context now has input; two new cases). src/test-utils/ports.ts needed no change | Task 2: alert module and fan-out |
| 2026-12-08 10:18 | 2 | started | | | Write alert.ts (build, scrub, inputText, flood control, sender, flush) and fanout.ts with tests |
| 2026-12-08 10:20 | 2 | done | this | src/adapters/reporter/alert.ts, alert.test.ts, fanout.ts, fanout.test.ts. The long-run secret pattern skips hyphens and needs a digit, so UUIDs and file paths stay readable | Task 3: telegram adapter |
| 2026-12-08 10:20 | 3 | started | | | Write the telegram adapter, fixtures and test |
| 2026-12-08 10:20 | 3 | done | this | src/adapters/reporter/telegram/index.ts, errors.ts, telegram.test.ts, fixtures/** | Task 4: webhook adapter. R20 (adapter runs the contract) fails until task 5 adds the contract test files |
| 2026-12-08 10:20 | 4 | started | | | Write the webhook adapter, fixtures and test |
| 2026-12-08 10:21 | 4 | done | this | src/adapters/reporter/webhook/index.ts, errors.ts, webhook.test.ts, fixtures/answers.json. Exports checkWebhookUrl for the startup check in task 6 | Task 5: contract suite |
| 2026-12-08 10:21 | 5 | started | | | Extend the contract suite; contract test files for telegram and webhook |
| 2026-12-08 10:23 | 5 | done | this | src/adapters/reporter/contract.test.ts, memory/memory.test.ts and log/log.test.ts (their observed now include details), telegram/telegram.contract.test.ts, webhook/webhook.contract.test.ts. none.test.ts was changed in task 1. Conformance fails only on the registry (telegram, webhook not imported) until task 6 | Task 6: wire alerts into the config |
| 2026-12-08 10:23 | 6 | started | | | alerts field and gating, registry entries, settings, startup checks, fan-out |
| 2026-12-08 10:24 | 6 | done | this | src/config/registry.ts (telegram, webhook entries; four settings; settingSecrets; reporter deps get the clock), profiles.ts (ALERT_ADAPTERS, alerts field, gating for local and dev, no duplicates), compose.ts (checks, fan-out), profiles.test.ts, compose.test.ts. Conformance passes | Task 7: docs and the protected config line |
| 2026-12-08 10:24 | 7 | started | | | Docs (provider-ports, environments, README) and prodSecretNames, approved by the user |
| 2026-12-08 10:25 | 7 | done | this | docs/provider-ports.md (new section 10, tables), docs/environments.md (gating), README.md (status), conformance.config.json (prodSecretNames, user approval 2026-12-08) | Task 8: full check |
| 2026-12-08 10:25 | 8 | started | | | pnpm check |
| 2026-12-08 10:26 | 8 | done | this | pnpm check passed (conformance, typecheck, tests 91 s, on Node 22 here; the repo asks for 24) | User review of the PR, then the plan goes to done. pharmadb scrape-alerts task 1 copies from this commit |
