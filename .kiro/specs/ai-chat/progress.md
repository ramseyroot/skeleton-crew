---
created: 2026-12-07
updated: 2026-12-07
---

# Progress: ai-chat

Append-only. Format and resume procedure: `docs/change-process.md`, section 7.

| When (UTC) | Task | State | Commit | Files | Next |
|---|---|---|---|---|---|
| 2026-12-07 17:02 | plan | done | 1718e2e | change-plan.md set to active | Start task 1 |
| 2026-12-07 17:02 | 1 | started | | | Data, settings, tools file, pure helpers |
| 2026-12-07 17:07 | 1 | done | this | src/features/ai-chat/domain.ts, settings.ts, tools.ts, pure.ts, testing.ts, pure.test.ts, domain.test.ts | Task 2: pure.chat.plan |
| 2026-12-07 17:07 | 2 | started | | | Shared step pure.chat.plan |
| 2026-12-07 17:09 | 2 | done | this | steps/pure/chat.plan.ts, chat.plan.test.ts. Also testing.ts gained test builders (testSettings, userMsg, assistantMsg, toolMsg, messageRow, summaryRow) | Task 3: pure.chat.finalInput |
| 2026-12-07 17:09 | 3 | started | | | Shared step pure.chat.finalInput |
| 2026-12-07 17:10 | 3 | done | this | steps/pure/chat.finalInput.ts, chat.finalInput.test.ts | Task 4: api.chat.summarize |
| 2026-12-07 17:10 | 4 | started | | | Shared step api.chat.summarize |
| 2026-12-07 17:11 | 4 | done | this | steps/api/chat.summarize.ts, chat.summarize.test.ts. Note: a step can only write a debug message, and redaction drops it outside local and dev, so the failure count is visible there only (design decision 23 said a kind-only entry) | Task 5: db.chat.saveSummary |
| 2026-12-07 17:11 | 5 | started | | | Shared step db.chat.saveSummary |
| 2026-12-07 17:11 | 5 | done | this | steps/db/chat.saveSummary.ts, chat.saveSummary.test.ts. Any failed write of a summary (not only a conflict) falls back to the window input | Task 6: api.chat.reply |
| 2026-12-07 17:11 | 6 | started | | | Shared step api.chat.reply |
| 2026-12-07 17:12 | 6 | done | this | steps/api/chat.reply.ts, chat.reply.test.ts. A reply with no text and no tool call is an upstream error (retryable) | Task 7: db.chat.saveReply |
| 2026-12-07 17:12 | 7 | started | | | Shared step db.chat.saveReply |
| 2026-12-07 17:12 | 7 | done | this | steps/db/chat.saveReply.ts, chat.saveReply.test.ts. The turn it returns is `{ text, pending, model, usage }` (the design listed `toolCalls` and `pending`, which would be the same list) | Task 8: pure.chat.parsePage |
| 2026-12-07 17:12 | 8 | started | | | Shared step pure.chat.parsePage |
| 2026-12-07 17:13 | 8 | done | this | steps/pure/chat.parsePage.ts, chat.parsePage.test.ts | Task 9: strip chat.start |
| 2026-12-07 17:13 | 9 | started | | | Strip chat.start |
| 2026-12-07 17:17 | 9 | done | this | steps/pure/chat.parseStart.ts, steps/db/chat.start.ts, strips/chat.start.strip.ts and their tests. Also (after tsc): a text-only `ChatMessage` type in domain.ts, used instead of the port `Message` in pure.ts, testing.ts, the steps and their tests | Task 10: strip chat.list |
| 2026-12-07 17:17 | 10 | started | | | Strip chat.list |
| 2026-12-07 17:18 | 10 | done | this | steps/db/chat.list.ts, strips/chat.list.strip.ts and their tests. The cursor names the last conversation (update time and id), not an offset | Task 11: strip chat.history |
| 2026-12-07 17:18 | 11 | started | | | Strip chat.history |
| 2026-12-07 17:19 | 11 | done | this | steps/db/chat.history.ts, strips/chat.history.strip.ts and their tests. Also testing.ts gained seedConversation. The cursor is the position of the last item (a summary sits just after the last message it covers) | Task 12: strip chat.delete |
| 2026-12-07 17:19 | 12 | started | | | Strip chat.delete |
| 2026-12-07 17:20 | 12 | done | this | steps/db/chat.delete.ts, strips/chat.delete.strip.ts and their tests | Task 13: strip chat.send |
| 2026-12-07 17:20 | 13 | started | | | Strip chat.send |
| 2026-12-07 17:26 | 13 | done | this | steps/pure/chat.parseSend.ts, steps/db/chat.openSend.ts, strips/chat.send.strip.ts and their tests. Also a new file src/features/ai-chat/open.ts (the owner check, caps and row store that openSend and openSubmit share), and resolveSettings and resolveLimit added to pure.ts | Task 14: strip chat.submitResults, endpoints, feature module |
| 2026-12-07 17:26 | 14 | started | | | Strip chat.submitResults, endpoints, feature module |
| 2026-12-07 17:33 | 14 | done | this | steps/pure/chat.parseSubmit.ts, steps/db/chat.openSubmit.ts, strips/chat.submitResults.strip.ts, endpoints.ts, feature.ts, index.ts, feature.json, features.catalog.json and the tests. scripts/conformance/test/catalog-features.test.ts lists six features. tests/lib/feature.test.ts and tests/e2e/platform.test.ts need no change (they do not count features). testing.ts gained scriptedLlm | Task 15: regenerate the catalog, the loop test |
| 2026-12-07 17:34 | 15 | started | | | Regenerate the catalog, the loop test |
| 2026-12-07 17:45 | 15 | done | this | docs/generated/catalog.md, docs/generated/catalog.json, src/features/ai-chat/loop.test.ts. Also the times of the earlier rows in this file were corrected to the real commit times | Task 16: docs |
| 2026-12-07 17:46 | 16 | started | | | Docs |
| 2026-12-07 17:50 | 16 | done | this | docs/ai-chat.md (new), docs/provider-ports.md (one line), README.md (one line) | Task 17: full check |
| 2026-12-07 17:52 | 17 | started | | | Full check |
| 2026-12-07 18:10 | 17 | done | this | progress.md. tsc green. App tests 1249 pass, 17 skipped, 0 fail. Conformance tests 172 pass. pnpm feature enable then disable on a scratch copy: tsc green while on, and the tree is back as it was. Conformance: all rules pass except R38 (7 errors): the rule expects a step shared by two strips in src/shared/steps/, but these steps are shared inside one feature and live in its own steps folder. R38 is a protected rule file. Needs the user | User review, then the R38 decision, then set the plan done |
| 2026-12-07 18:05 | 17 | done | this | Out of plan, with the user's unlock: scripts/conformance/rules/R38-plan-shared-new-once.ts also accepts a shared step in the one feature whose strips use it (src/features/<f>/steps/<class>/). R38 fixtures and docs/conformance-rules.md updated. Conformance PASSED, 0 errors. Conformance tests 172 pass (the hook timing test passed on a rerun alone) | User review, then set the plan done |
