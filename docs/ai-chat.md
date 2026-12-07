---
created: 2026-12-07
updated: 2026-12-07
---

# AI chat (`ai-chat` feature)

`src/features/ai-chat/` stores conversations with the model in the app's own database, builds each model input from them, and calls the `Llm` port. It ships installed off. Spec: `.kiro/specs/ai-chat/`.

## Turning it on and off

```sh
pnpm feature enable ai-chat --yes    # adds the line in src/app/features.ts and the four route stubs
pnpm feature disable ai-chat --yes   # removes them again; the folder stays and stays tested
```

An `enable` followed by a `disable` leaves the tree as it was. The feature needs `accounts` (for sign-in) and the `database` and `llm` ports.

The profile must turn on the `chat` ability, or every send is refused by the port with `forbidden`:

```json
"llm": { "adapter": "anthropic", "abilities": ["text", "json", "chat"] }
```

Add `tools` too when the app puts tools in `tools.ts`.

## Memory choices and the input limit

The history lives in two collections: `conversations` and `chat_messages`. No provider-side state is used (no stored conversations, no provider compaction), so the app owns the data, can switch providers, and works offline with the `canned` adapter.

Each call sends only part of the history. `MEMORY` in `settings.ts` picks how:

| Choice | What is sent | Extra model calls |
|---|---|---|
| `window` (default) | The last `WINDOW_SIZE` (20) messages | None |
| `summary` | A stored summary in the system text, then the messages after it | One when a summary is due |

With `summary`, a summary is due when the messages after the last summary pass `SUMMARY_TRIGGER` (80%) of the input limit. The last `KEEP_RECENT` (8) messages are never summarized. A new summary covers the old one, so one summary stands for the whole older chat. Summaries are new rows: old ones are kept until the conversation is deleted. A failed summary does not fail the send: the call uses the `window` cut, and a debug log entry records only the error kind.

The input limit is an estimate: characters divided by 4. The default is `INPUT_LIMIT_TOKENS` (6000). A send or a submit may pass a lower `inputLimit`. A higher one is ignored. Over the limit, the oldest messages are dropped, never splitting a tool call from its result, and the input always starts with a user message. A last message that is over the limit alone is refused before any model call.

## Settings

All in `src/features/ai-chat/settings.ts`:

| Constant | Default | Meaning |
|---|---|---|
| `SYSTEM_PROMPT` | "You are a helpful assistant." | The system text of every reply call |
| `MEMORY` | `window` | `window` or `summary` |
| `WINDOW_SIZE` | 20 | Messages sent with `window` |
| `INPUT_LIMIT_TOKENS` | 6000 | Highest estimated input of one call |
| `SUMMARY_TRIGGER` | 0.8 | Share of the limit that makes a summary due |
| `KEEP_RECENT` | 8 | Messages never summarized |
| `SUMMARY_MAX_OUTPUT_TOKENS` | 400 | Size of a summary |
| `REPLY_MAX_OUTPUT_TOKENS` | 800 | Size of a reply |
| `DAILY_CAP` | 100 | User messages, tool results and summaries per account per UTC day |
| `MAX_ROWS` | 400 | Stored rows per conversation, summaries included |
| `MAX_TEXT_CHARS` | 4000 | Length of one message |
| `MAX_TITLE_CHARS` | 80 | Length of a title |
| `MAX_TOOL_ROUNDS` | 5 | Rounds of tool results after one user message |

The daily cap adds to the API pipeline's own per-minute limit and monthly quota. It does not replace them.

## Routes

All take a session or an API key. Errors use the pipeline's one shape and status table.

| Method and path | Strip | Body or query | Success |
|---|---|---|---|
| `POST /api/v1/chat/conversations` | `chat.start` | `{ title? }` | 201, `{ id }` |
| `GET /api/v1/chat/conversations` | `chat.list` | `?cursor&limit` | 200, `{ items, nextCursor }`, newest first |
| `DELETE /api/v1/chat/conversations/{id}` | `chat.delete` | | 200, `{ deleted: true }` |
| `GET /api/v1/chat/conversations/{id}/messages` | `chat.history` | `?cursor&limit&summaries=1` | 200, `{ items, nextCursor }` |
| `POST /api/v1/chat/conversations/{id}/messages` | `chat.send` | `{ text, inputLimit? }` | 200, `{ text, pending, model, usage }` |
| `POST /api/v1/chat/conversations/{id}/results` | `chat.submitResults` | `{ results: [{ callId, name, result, isError? }], inputLimit? }` | 200, as for a send |

A missing conversation and another account's conversation both answer the same 404. A send while tool calls wait for results is a 400. The daily cap is a 429. A model failure keeps the stored user message and answers with the port's error kind (502, 503 or 429).

## Tools and the loop

`src/features/ai-chat/tools.ts` exports `chatTools`, empty by default. Add tools with `defineTool`. The model may then answer with tool calls. The feature runs none: `chat.send` returns them as `pending` and stores them. A strip is a straight chain of steps, so the loop lives in the app's own route:

```ts
let turn = await runStrip(chatSend, ports, { principal, conversationId, text });
for (let round = 0; turn.ok && turn.value.pending.length > 0; round++) {
  if (round >= MAX_TOOL_ROUNDS) break;                               // stop after 5 rounds
  const waiting = turn.value.pending.filter((c) => needsYes(c) && !confirmed.has(c.id));
  if (waiting.length > 0) return askThePerson(waiting);               // a call that needs confirmation waits
  const results = [];
  for (const call of turn.value.pending) {
    const outcome = await runToolCall({ tools: chatTools, allowed, call, confirmed: confirmed.has(call.id), run: (input) => myToolStrip(principal, input), where });
    results.push(toolResult(call, outcome));                          // a failure sends a fixed text only
  }
  turn = await runStrip(chatSubmitResults, ports, { principal, conversationId, results });
}
```

Each tool runs through the app's own tool strip, bound to the signed-in principal, so its permissions and budget apply. A tool that is not read-only always needs a person's yes. The feature also refuses a 6th round of results itself, so a route that forgets the limit is still stopped. `src/features/ai-chat/loop.test.ts` runs this loop.

## Who can read chats

Only the owning account can list, read, send to or delete a conversation, through a session or its own API key. No administrator can read another account's chats through the feature. Every strip is marked `sensitive`: no message text, summary text, tool input or tool result is written to a log entry, a report or an error. Stored chats are private data in the app's database: backups and retention are the app's duty. `chat.delete` removes a conversation and all its rows in one atomic write.

## Not included

- Screens. A chat page is a later spec that starts with mockups.
- Tools. The feature gives the hook, not any tool.
- Images and PDFs in a chat, and streaming replies.
- Memory kept by a provider (OpenAI stored conversations, provider compaction, Anthropic context editing).
- A real tokenizer. The estimate is characters divided by 4.
- Sharing a conversation, and administrator access.
- A spend cap in money. The cap is a message count.
