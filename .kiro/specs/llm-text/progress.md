---
created: 2026-12-07
updated: 2026-12-07
---

# Progress: llm-text

Append-only. Format and resume procedure: `docs/change-process.md`, section 7.

| When (UTC) | Task | State | Commit | Files | Next |
|---|---|---|---|---|---|
| 2026-12-07 15:10 | plan | done | f515113 | change-plan.md set to active | Start task 1 |
| 2026-12-07 15:11 | 1 | started | | | Write the port, defineTool and the shared code |
| 2026-12-07 15:25 | 1 | done | this | src/ports/llm.ts, src/ports/llm.test.ts, src/adapters/llm/shared.ts, src/adapters/llm/shared.test.ts | Task 2: canned adapter. Rules R18 and R19 fail until adapters and the contract suite exist (tasks 2 to 8) |
| 2026-12-07 15:26 | 2 | started | | | Write the canned adapter and its test |
| 2026-12-07 15:32 | 2 | done | this | src/adapters/llm/canned/index.ts, errors.ts, canned.test.ts | Task 3: anthropic adapter |
