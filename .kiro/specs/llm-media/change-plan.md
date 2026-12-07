---
status: active
created: 2026-12-07
updated: 2026-12-07
---

# Change Plan: LLM Media, Chat and Actions

The catalog (`docs/generated/catalog.md`) was read. This spec creates no strip and no step, and changes none. It extends the `Llm` port and its adapters, which are not steps, and adds two helpers in `src/lib/` and one wrapper in `src/adapters/llm/`.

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
| src/ports/llm.ts | 1 | Part, message, tool result and image types, the input schema with its limits, `accepts`, `produces`, `generateImage`, the two helpers, `ToolCall` gets an `id` |
| src/ports/llm.test.ts | 1 | Cases for the new input forms, limits, message order and helpers |
| src/adapters/llm/shared.ts | 2 | `normalizeInput`, `inputError`, `checkAccepts`, `toBase64`, `mediaStats`, `ensureCallIds`, log fields for media and images, `keepOfferedCalls` keeps the id |
| src/adapters/llm/shared.test.ts | 2 | Cases for the above |
| src/adapters/llm/canned/index.ts | 4 | Messages, media rules, tool call ids, image output, `accepts` and `produces` |
| src/adapters/llm/canned/canned.test.ts | 4 | New cases, and the tool call shape with an id |
| src/adapters/llm/anthropic/map.ts | 5 | Build the request from messages, media blocks, tool results |
| src/adapters/llm/anthropic/index.ts | 5 | `accepts`, `produces`, `generateImage` returns `forbidden`, input check |
| src/adapters/llm/anthropic/anthropic.test.ts | 5 | The tool call shape with an id |
| src/adapters/llm/openai/map.ts | 6 | Messages, media parts, tool results, image request and reply |
| src/adapters/llm/openai/index.ts | 6 | `accepts`, `produces`, `generateImage`, `imageModel` |
| src/adapters/llm/openai/openai.test.ts | 6 | The tool call shape with an id |
| src/adapters/llm/gemini/map.ts | 7 | Messages, `inlineData`, `functionResponse`, image request and reply |
| src/adapters/llm/gemini/index.ts | 7 | `accepts`, `produces`, `generateImage`, `imageModel` |
| src/adapters/llm/gemini/gemini.test.ts | 7 | The tool call shape with an id |
| src/lib/tool-call.test.ts | 8 | The tool call shape with an id |
| src/adapters/llm/contract.test.ts | 9 | New cases for every new ability, and an image scenario |
| src/adapters/llm/canned/canned.contract.test.ts | 9 | New scenarios |
| src/adapters/llm/anthropic/anthropic.contract.test.ts | 9 | New scenarios |
| src/adapters/llm/openai/openai.contract.test.ts | 9 | New scenarios |
| src/adapters/llm/gemini/gemini.contract.test.ts | 9 | New scenarios |

Existing files outside the guarded folders:

| File | Task | Reason |
|---|---|---|
| src/config/registry.ts | 10 | `llmImageModel` and `llmAbilities` in `Settings`, every `llm` entry wrapped with `limitAbilities` |
| src/config/profiles.ts | 10 | The `llm` section with `abilities` and its default |
| src/config/compose.ts | 10 | Read `LLM_IMAGE_MODEL`, the startup refusals |
| src/config/profiles.test.ts | 10 | New cases |
| src/config/compose.test.ts | 10 | New cases |
| src/test-utils/ports.ts | 10 | The test `llm` is built with all abilities on |
| tests/lib/step.test.ts | 10 | Only if the `Llm` type needs a change here |
| tests/lib/strip.test.ts | 10 | Only if the `Llm` type needs a change here |
| docs/provider-ports.md | 11 | The Llm section and the built-adapters table |
| README.md | 11 | The abilities |
| docs/app-parts-checklist.md | 11 | Item 55 lists the six abilities and what each costs |
| docs/app-coverage.template.md | 11 | Row 55 lists the abilities. Rule R28 is run after |
| .kiro/specs/llm-media/progress.md | 12 | Final rows |

## New files

| Task | Files |
|---|---|
| 3 | `src/adapters/llm/abilities.ts`, `src/adapters/llm/abilities.test.ts` |
| 5 | `src/adapters/llm/anthropic/anthropic.media.test.ts`, `src/adapters/llm/anthropic/fixtures/**` |
| 6 | `src/adapters/llm/openai/openai.media.test.ts`, `src/adapters/llm/openai/fixtures/**` |
| 7 | `src/adapters/llm/gemini/gemini.media.test.ts`, `src/adapters/llm/gemini/fixtures/**` |
| 8 | `src/lib/tool-loop.ts`, `src/lib/tool-loop.test.ts` |

## Protected files

None. No rule file, hook, steering file or `conformance.config.json` is edited, so no unlock is needed.

## Notes on order

From task 1 the `Llm` type needs new members, so `tsc` stays red until the adapters are done in task 7. Tasks 1 to 6 run only their own test file. `tsc` and the conformance rules run from task 7. Each task is still one commit.

## Affected strip tests

None.
