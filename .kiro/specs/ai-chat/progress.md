---
created: 2026-12-07
updated: 2026-12-07
---

# Progress: ai-chat

Append-only. Format and resume procedure: `docs/change-process.md`, section 7.

| When (UTC) | Task | State | Commit | Files | Next |
|---|---|---|---|---|---|
| 2026-12-07 20:00 | plan | done | 1718e2e | change-plan.md set to active | Start task 1 |
| 2026-12-07 20:01 | 1 | started | | | Data, settings, tools file, pure helpers |
| 2026-12-07 20:30 | 1 | done | this | src/features/ai-chat/domain.ts, settings.ts, tools.ts, pure.ts, testing.ts, pure.test.ts, domain.test.ts | Task 2: pure.chat.plan |
| 2026-12-07 20:40 | 2 | started | | | Shared step pure.chat.plan |
| 2026-12-07 20:55 | 2 | done | this | steps/pure/chat.plan.ts, chat.plan.test.ts. Also testing.ts gained test builders (testSettings, userMsg, assistantMsg, toolMsg, messageRow, summaryRow) | Task 3: pure.chat.finalInput |
| 2026-12-07 21:00 | 3 | started | | | Shared step pure.chat.finalInput |
| 2026-12-07 21:10 | 3 | done | this | steps/pure/chat.finalInput.ts, chat.finalInput.test.ts | Task 4: api.chat.summarize |
| 2026-12-07 21:15 | 4 | started | | | Shared step api.chat.summarize |
| 2026-12-07 21:30 | 4 | done | this | steps/api/chat.summarize.ts, chat.summarize.test.ts. Note: a step can only write a debug message, and redaction drops it outside local and dev, so the failure count is visible there only (design decision 23 said a kind-only entry) | Task 5: db.chat.saveSummary |
| 2026-12-07 21:35 | 5 | started | | | Shared step db.chat.saveSummary |
| 2026-12-07 21:45 | 5 | done | this | steps/db/chat.saveSummary.ts, chat.saveSummary.test.ts. Any failed write of a summary (not only a conflict) falls back to the window input | Task 6: api.chat.reply |
| 2026-12-07 21:50 | 6 | started | | | Shared step api.chat.reply |
| 2026-12-07 22:00 | 6 | done | this | steps/api/chat.reply.ts, chat.reply.test.ts. A reply with no text and no tool call is an upstream error (retryable) | Task 7: db.chat.saveReply |
| 2026-12-07 22:05 | 7 | started | | | Shared step db.chat.saveReply |
| 2026-12-07 22:20 | 7 | done | this | steps/db/chat.saveReply.ts, chat.saveReply.test.ts. The turn it returns is `{ text, pending, model, usage }` (the design listed `toolCalls` and `pending`, which would be the same list) | Task 8: pure.chat.parsePage |
| 2026-12-07 22:25 | 8 | started | | | Shared step pure.chat.parsePage |
| 2026-12-07 22:35 | 8 | done | this | steps/pure/chat.parsePage.ts, chat.parsePage.test.ts | Task 9: strip chat.start |
| 2026-12-07 22:40 | 9 | started | | | Strip chat.start |
| 2026-12-07 23:05 | 9 | done | this | steps/pure/chat.parseStart.ts, steps/db/chat.start.ts, strips/chat.start.strip.ts and their tests. Also (after tsc): a text-only `ChatMessage` type in domain.ts, used instead of the port `Message` in pure.ts, testing.ts, the steps and their tests | Task 10: strip chat.list |
| 2026-12-07 23:10 | 10 | started | | | Strip chat.list |
| 2026-12-07 23:25 | 10 | done | this | steps/db/chat.list.ts, strips/chat.list.strip.ts and their tests. The cursor names the last conversation (update time and id), not an offset | Task 11: strip chat.history |
| 2026-12-07 23:30 | 11 | started | | | Strip chat.history |
| 2026-12-07 23:50 | 11 | done | this | steps/db/chat.history.ts, strips/chat.history.strip.ts and their tests. Also testing.ts gained seedConversation. The cursor is the position of the last item (a summary sits just after the last message it covers) | Task 12: strip chat.delete |
| 2026-12-07 23:55 | 12 | started | | | Strip chat.delete |
| 2026-12-08 00:10 | 12 | done | this | steps/db/chat.delete.ts, strips/chat.delete.strip.ts and their tests | Task 13: strip chat.send |
| 2026-12-08 00:15 | 13 | started | | | Strip chat.send |
| 2026-12-08 01:10 | 13 | done | this | steps/pure/chat.parseSend.ts, steps/db/chat.openSend.ts, strips/chat.send.strip.ts and their tests. Also a new file src/features/ai-chat/open.ts (the owner check, caps and row store that openSend and openSubmit share), and resolveSettings and resolveLimit added to pure.ts | Task 14: strip chat.submitResults, endpoints, feature module |
| 2026-12-08 01:15 | 14 | started | | | Strip chat.submitResults, endpoints, feature module |
| 2026-12-08 02:30 | 14 | done | this | steps/pure/chat.parseSubmit.ts, steps/db/chat.openSubmit.ts, strips/chat.submitResults.strip.ts, endpoints.ts, feature.ts, index.ts, feature.json, features.catalog.json and the tests. scripts/conformance/test/catalog-features.test.ts lists six features. tests/lib/feature.test.ts and tests/e2e/platform.test.ts need no change (they do not count features). testing.ts gained scriptedLlm | Task 15: regenerate the catalog, the loop test |
