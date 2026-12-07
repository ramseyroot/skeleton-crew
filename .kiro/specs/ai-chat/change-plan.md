---
status: active
created: 2026-12-07
updated: 2026-12-07
---

# Change Plan: AI Chat

The catalog (`docs/generated/catalog.md`) was read. It has no `chat` step and no `chat` strip, and no step of another feature does this work. This spec creates 6 strips and 16 steps, all new. It reuses and modifies no step, so no existing strip is affected.

## Strips in this spec

- chat.start
- chat.list
- chat.history
- chat.delete
- chat.send
- chat.submitResults

## Steps

| Step | Action | Used by (this spec) | Affected strips | Reason | Distinct from |
|---|---|---|---|---|---|
| pure.chat.parseStart | new | chat.start | | Checks the optional title | |
| db.chat.start | new | chat.start | | Creates the conversation | |
| pure.chat.parsePage | new | chat.list, chat.history | | Checks `limit` and `cursor` for both. Shared, so built once in its own task before them | |
| db.chat.list | new | chat.list | | Lists the account's conversations | |
| db.chat.history | new | chat.history | | Reads the messages of one conversation | |
| db.chat.delete | new | chat.delete | | Removes a conversation and its rows | |
| pure.chat.parseSend | new | chat.send | | Checks the text and `inputLimit` | |
| db.chat.openSend | new | chat.send | | Owner check, caps, stores the user message | db.chat.openSubmit: that one stores a tool message after checking results against pending calls |
| pure.chat.parseSubmit | new | chat.submitResults | | Checks the results and `inputLimit` | |
| db.chat.openSubmit | new | chat.submitResults | | Owner check, caps, round count, results match pending calls, stores the tool message | db.chat.openSend: that one stores a user message |
| pure.chat.plan | new | chat.send, chat.submitResults | | Builds the input and says whether a summary is due. Shared | |
| api.chat.summarize | new | chat.send, chat.submitResults | | Makes the summary, never fails the strip. Shared | |
| db.chat.saveSummary | new | chat.send, chat.submitResults | | Stores a new summary row. Shared | |
| pure.chat.finalInput | new | chat.send, chat.submitResults | | Applies the input limit, builds the system text and messages. Shared | |
| api.chat.reply | new | chat.send, chat.submitResults | | One model call. Shared | |
| db.chat.saveReply | new | chat.send, chat.submitResults | | Stores the assistant message and returns the reply. Shared | |

Seven steps are shared by more than one strip. Each is created once, in its own sequential task, before the strips that use it (tasks 2 to 8). The rest are used by one strip and are made in that strip's task.

## Existing files to edit

Existing files in the guarded folders (`src/features`, `src/shared`, `src/ports`, `src/adapters`, `src/lib`): none. Every file under `src/features/ai-chat/` is new.

Existing files outside the guarded folders:

| File | Task | Reason |
|---|---|---|
| features.catalog.json | 14 | The `ai-chat` entry, with `requires: ["accounts"]` and the ports `database` and `llm` |
| scripts/conformance/test/catalog-features.test.ts | 14 | It lists the five features by name and must now expect six |
| tests/lib/feature.test.ts | 14 | Only if it counts the features. Checked in task 14 |
| tests/e2e/platform.test.ts | 14 | Only if it counts the features. Checked in task 14 |
| docs/generated/catalog.md | 15 | Regenerated with `pnpm conformance --write-catalog` |
| docs/generated/catalog.json | 15 | Regenerated with the same command |
| docs/provider-ports.md | 16 | One line that points to the feature |
| README.md | 16 | One line that points to the feature |
| src/app/features.ts | none | The feature ships installed off, so it is not listed |
| .kiro/specs/ai-chat/progress.md | 17 | Final rows |

## New files

| Task | Files |
|---|---|
| 1 | `src/features/ai-chat/domain.ts`, `settings.ts`, `tools.ts`, `pure.ts` (the helpers), `testing.ts`, and their tests |
| 2 | `steps/pure/chat.plan.ts` and its test |
| 3 | `steps/pure/chat.finalInput.ts` and its test |
| 4 | `steps/api/chat.summarize.ts` and its test |
| 5 | `steps/db/chat.saveSummary.ts` and its test |
| 6 | `steps/api/chat.reply.ts` and its test |
| 7 | `steps/db/chat.saveReply.ts` and its test |
| 8 | `steps/pure/chat.parsePage.ts` and its test |
| 9 | `steps/pure/chat.parseStart.ts`, `steps/db/chat.start.ts`, `strips/chat.start.strip.ts` and tests |
| 10 | `steps/db/chat.list.ts`, `strips/chat.list.strip.ts` and tests |
| 11 | `steps/db/chat.history.ts`, `strips/chat.history.strip.ts` and tests |
| 12 | `steps/db/chat.delete.ts`, `strips/chat.delete.strip.ts` and tests |
| 13 | `steps/pure/chat.parseSend.ts`, `steps/db/chat.openSend.ts`, `strips/chat.send.strip.ts` and tests |
| 14 | `steps/pure/chat.parseSubmit.ts`, `steps/db/chat.openSubmit.ts`, `strips/chat.submitResults.strip.ts`, `endpoints.ts`, `feature.ts`, `index.ts`, `feature.json` and tests |
| 16 | `docs/ai-chat.md` |

## Protected files

None. No rule file, hook, steering file or `conformance.config.json` is edited, so no unlock is needed.

## Affected strip tests

None. No existing strip is changed.
