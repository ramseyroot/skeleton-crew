---
status: active
created: 2026-12-07
updated: 2026-12-07
---

# Change Plan: LLM Text

The catalog (`docs/generated/catalog.md`) was read. This spec adds one port, four adapters and one library function. It creates no strip and no step, and changes none. `runToolCall` runs a step that a strip already lists, so it adds no step.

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
| src/lib/step.ts | 7 | `Ports` gets `llm`, and `PortName` gets `llm` |

Existing files outside the guarded folders:

| File | Task | Reason |
|---|---|---|
| src/config/registry.ts | 7 | Four `llm` entries with their hosts, and `llmModel` and `llmKey` in `Settings` |
| src/config/profiles.ts | 7 | The `llm` slot, `canned` in `local` and `dev`, the prod rules |
| src/config/compose.ts | 7 | Read `LLM_MODEL` and `LLM_API_KEY`, add the missing-setting check, build the port |
| src/config/profiles.test.ts | 7 | New cases |
| src/config/compose.test.ts | 7 | New cases |
| src/test-utils/ports.ts | 7 | The `llm` port for tests |
| src/app/runtime.ts | 7 | Only if the runtime needs a change to pass the port. Checked in task 7. Left out of the task's `Writes:` if not needed |
| docs/provider-ports.md | 9 | The `Llm` row is filled in, and an example reply schema |
| README.md | 9 | The port is listed |
| conformance.config.json | 9 | `prodSecretNames` gets `LLM_API_KEY`. Protected, needs the user's unlock |

## New files

| Task | Files |
|---|---|
| 1 | `src/ports/llm.ts`, `src/ports/llm.test.ts`, `src/adapters/llm/shared.ts`, `src/adapters/llm/shared.test.ts` |
| 2 | `src/adapters/llm/canned/index.ts`, `errors.ts`, `canned.test.ts` |
| 3 | `src/adapters/llm/anthropic/index.ts`, `map.ts`, `errors.ts`, `anthropic.test.ts`, `fixtures/**` |
| 4 | `src/adapters/llm/openai/index.ts`, `map.ts`, `errors.ts`, `openai.test.ts`, `fixtures/**` |
| 5 | `src/adapters/llm/gemini/index.ts`, `map.ts`, `errors.ts`, `gemini.test.ts`, `fixtures/**` |
| 6 | `src/lib/tool-call.ts`, `src/lib/tool-call.test.ts` |
| 8 | `src/adapters/llm/contract.test.ts` |

## Protected files (need the user's unlock)

| File | Task | Reason |
|---|---|---|
| conformance.config.json | 9 | `LLM_API_KEY` in `prodSecretNames` |

Only task 9 needs the unlock.

## Affected strip tests

None.
