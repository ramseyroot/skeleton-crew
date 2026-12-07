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
| 2026-12-07 15:33 | 3 | started | | | Write the anthropic adapter, fixtures and test. Also: completeJson takes no tools (validation error), so canned and the port note get one small touch-up
| 2026-12-07 15:50 | 3 | done | this | src/adapters/llm/anthropic/**, plus a small touch-up of src/adapters/llm/canned/index.ts, canned.test.ts and src/ports/llm.ts (completeJson takes no tools) | Task 4: openai adapter |
| 2026-12-07 15:51 | 4 | started | | | Write the openai adapter, fixtures and test |
| 2026-12-07 16:05 | 4 | done | this | src/adapters/llm/openai/** | Task 5: gemini adapter |
| 2026-12-07 16:06 | 5 | started | | | Write the gemini adapter, fixtures and test |
| 2026-12-07 16:20 | 5 | done | this | src/adapters/llm/gemini/** | Task 6: runToolCall |
| 2026-12-07 16:21 | 6 | started | | | Write runToolCall and its test |
| 2026-12-07 16:30 | 6 | done | this | src/lib/tool-call.ts, src/lib/tool-call.test.ts | Task 7: wiring |
| 2026-12-07 16:31 | 7 | started | | | Wire llm into step.ts, registry, profiles, compose, test-utils |
| 2026-12-07 17:05 | 7 | done | this | src/lib/step.ts, src/config/registry.ts, profiles.ts, compose.ts, profiles.test.ts, compose.test.ts, src/test-utils/ports.ts. Also tests/lib/step.test.ts and tests/lib/strip.test.ts (one line each: they build Ports by hand and now need llm). Not in the change plan, for the user to review. runtime.ts needed no change | Task 8: contract suite. R20 needs each adapter test to import ../contract.test.ts, so task 8 also adds one import and one call to each of the four adapter test files |
| 2026-12-07 17:06 | 8 | started | | | Write the contract suite and call it from the four adapter tests |
| 2026-12-07 17:30 | 8 | done | this | src/adapters/llm/contract.test.ts, plus four new files src/adapters/llm/<adapter>/<adapter>.contract.test.ts that call it (rule R20 needs a test per adapter that imports the contract; new files, so no existing file was edited) | Task 9: needs the unlock |
| 2026-12-07 17:31 | 9 | started | | | Docs edited. conformance.config.json waits for the user unlock |
| 2026-12-07 14:47 | 9 | done | this | docs/provider-ports.md, README.md, conformance.config.json | Task 10: full check |
| 2026-12-07 14:48 | 10 | started | | | Run the full check in parts |
| 2026-12-07 14:55 | 10 | done | this | .kiro/specs/llm-text/progress.md | User reviews, then the change plan is set to done |
