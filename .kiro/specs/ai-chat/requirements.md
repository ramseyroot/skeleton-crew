---
created: 2026-12-07
updated: 2026-12-07
---

# Requirements Document: AI Chat

## Introduction

The `Llm` port can take chat turns and tool results, but it keeps no history. An app that wants a chat has to store the turns, cut old ones, check who owns a conversation and cap use. Every app would write the same parts.

This spec adds an optional feature, `ai-chat`, that does those parts. It stores conversations and messages, sends a message to the model, and returns the reply. It ships installed off, so an app turns it on only when it needs it.

It gives strips and JSON API routes. It gives no screens, no tools and no media. Those are later specs.

### Terms

- **Conversation**: a list of messages that belongs to one account.
- **Message**: one turn: `user`, `assistant` or `tool`, as defined by the `Llm` port.
- **Round**: one call to the model.
- **Pending call**: a tool call the model asked for that has not been run yet.

### Decisions

All values below were approved by the user on 2026-12-07 (`confirmed`).

| # | Decision | Value | Status |
|---|---|---|---|
| D1 | Name and place | `ai-chat` in `src/features/ai-chat/`, listed in `features.catalog.json`. Needs `accounts`. Uses the `database` and `llm` ports | confirmed |
| D2 | On or off | Ships installed off. `pnpm feature enable ai-chat` turns it on. It stays tested while off | confirmed |
| D3 | Abilities | Needs the `chat` ability on in the profile. With it off, calls get `forbidden` from the port | confirmed |
| D4 | Scope | Text chat with stored history. Images and PDFs in chat are a later spec | confirmed |
| D5 | Screens | None. Strips and JSON API routes only. A screen is a later spec that starts with mockups | confirmed |
| D6 | Conversations | A `conversations` collection | confirmed |
| D7 | Messages | A `chat_messages` collection. The message is stored as JSON text | confirmed |
| D8 | Privacy | The strips are marked `sensitive` | confirmed |
| D9 | Delete | A conversation and its messages are removed in one atomic write | confirmed |
| D10 | Demo data | None | confirmed |
| D11 | Strips | `chat.start`, `chat.send`, `chat.submitResults`, `chat.history`, `chat.list`, `chat.delete` | confirmed |
| D12 | One round per send | A strip is a straight chain of steps and holds no loop. `chat.send` makes one model call | confirmed |
| D13 | Actions | Tool calls come back as pending. The app runs each through its own tool strip and `runToolCall`, then calls `chat.submitResults`, which makes the next call | confirmed |
| D14 | The loop | The app's route repeats the rounds, at most 5. A call that needs confirmation waits for a person. The feature ships no tools | confirmed |
| D15 | History sent | The last 20 messages, never splitting a tool call from its result | confirmed |
| D16 | System prompt | One constant in the feature that an app edits | confirmed |
| D17 | Who may do what | Only the owning account can read, send to or delete a conversation | confirmed |
| D18 | Daily cap | 100 messages per account per day, counted from stored messages. Over the cap is `rate_limited` | confirmed |
| D19 | Reply size | `maxOutputTokens` is a constant, default 800 | confirmed |
| D20 | Routes | JSON routes under `/api/v1/chat`, as route stubs in `feature.json`. Session or API key sign-in | confirmed |

---

## Requirements

### Requirement 1: The feature and how it is turned on

**User Story:** As an app developer, I want chat to be an option I switch on, so that an app that does not need it pays nothing and carries no risk.

#### Acceptance Criteria

1. THE feature SHALL live in `src/features/ai-chat/` with a `feature.json` manifest, an `index.ts` and its steps, strips, domain, tests and route stubs, like every other feature.
2. THE feature SHALL ship installed off: not in `src/app/features.ts`, and with no route stubs in `src/app/`.
3. `pnpm feature enable ai-chat --yes` SHALL turn it on, and `disable` SHALL turn it off, with no other change to the feature's own files.
4. THE feature SHALL be listed in `features.catalog.json` with `requires: ["accounts"]` and the ports it imports, so `pnpm feature list` shows it as `installed off`, and rule R46 stays true.
5. THE feature SHALL NOT import another feature (rule R42). It SHALL get the signed-in account from the principal the API pipeline passes in.
6. WHEN the feature is on and the profile's `llm.abilities` does not include `chat`, THEN a send SHALL return the `forbidden` error from the port, with its message naming the ability. THE docs SHALL say to turn `chat` on.
7. THE feature SHALL work with every `llm` adapter, including `canned`, so it can be tested offline.

### Requirement 2: Stored data

**User Story:** As an app developer, I want conversations stored in the database, so that a chat survives a restart and can be shown again.

#### Acceptance Criteria

1. THE feature SHALL define a `conversations` collection with: id, account id, optional title, created time and updated time.
2. THE feature SHALL define a `chat_messages` collection with: id, conversation id, account id, an order number that is unique within a conversation, the role, the message as JSON text, and the created time.
3. THE feature SHALL use only the `Database` port and the migration form the other features use.
4. THE feature SHALL keep collection names distinct from every other feature's (`assertDistinctCollections`).
5. THE stored message SHALL be exactly the `Message` type of the `Llm` port, so it can be sent back unchanged.
6. THE feature SHALL add no seed, no sample conversation and no demo account.

### Requirement 3: Starting and listing conversations

**User Story:** As a signed-in user, I want to start a conversation and see my conversations, so that I can come back to them.

#### Acceptance Criteria

1. `chat.start` SHALL create a conversation for the signed-in account, with an optional title of at most 80 characters, and return its id.
2. `chat.list` SHALL return the signed-in account's conversations, newest first, with a page size and a cursor. It SHALL never return another account's conversation.
3. `chat.history` SHALL return the messages of one conversation in order, with a page size and a cursor, only for its owner.
4. WHEN a conversation does not exist or belongs to another account, THEN each strip SHALL return the same `not_found` error for both cases, so a stranger cannot learn that an id exists.
5. A request with no signed-in principal SHALL return `unauthorized`.

### Requirement 4: Sending a message

**User Story:** As a signed-in user, I want to send a message and get the model's reply, so that I can chat.

#### Acceptance Criteria

1. `chat.send` SHALL take a conversation id and the text of one user message, and SHALL check that the signed-in account owns the conversation.
2. THE text SHALL be 1 to 4000 characters. A message outside that SHALL return a `validation` error before any model call.
3. `chat.send` SHALL store the user message, build the input from the last 20 stored messages, make one model call with `maxOutputTokens` 800 and the feature's system prompt, store the assistant message, and return the reply text and any pending calls.
4. THE history cut SHALL NOT separate an assistant message that holds tool calls from the tool message that answers it, and SHALL start with a user message.
5. WHEN the model call fails, THEN the stored user message SHALL stay, no assistant message SHALL be stored, and the error SHALL be returned with its kind and its retry flag.
6. THE reply and the stored messages SHALL be the data the port returned. THE feature SHALL NOT run any tool, and SHALL NOT treat model output as instructions.
7. THE order number SHALL be assigned so that two sends at the same time to one conversation cannot store the same number. WHEN they would collide, THEN one SHALL return `conflict`, retryable.

### Requirement 5: Tool calls and results

**User Story:** As an app developer, I want the model's tool calls handed to my code, so that each action runs under my rules.

#### Acceptance Criteria

1. WHEN a reply holds tool calls, THEN `chat.send` SHALL return them as pending, each with its id, name and input, and SHALL have stored the assistant message with those calls.
2. THE feature SHALL ship no tools and SHALL pass the tools the app gives it, if any, to the model.
3. `chat.submitResults` SHALL take a conversation id and one result for each pending call of the last assistant message. IT SHALL store a `tool` message, make the next model call as in Requirement 4, store the assistant message and return the reply and any pending calls.
4. `chat.submitResults` SHALL return a `validation` error, and store nothing, when the results do not match the pending calls exactly.
5. THE feature SHALL document the loop an app writes in its route: send, run each pending call through `runToolCall` with the app's own tool strips, submit the results, and stop after at most 5 rounds. A call that needs confirmation waits for a person.
6. THE feature SHALL return a `validation` error from `chat.submitResults` when the conversation already holds 5 rounds of results since the last user message.

### Requirement 6: Limits and cost

**User Story:** As an owner, I want a cap on use, so that one account cannot run up a large bill.

#### Acceptance Criteria

1. AN account SHALL be able to send at most 100 messages per day, counted from its stored user and tool messages created since the start of the current day in UTC.
2. WHEN the cap is reached, THEN `chat.send` and `chat.submitResults` SHALL return `rate_limited`, retryable, with a message that holds no other account's data, and SHALL make no model call.
3. THE cap, the history size, the message length and `maxOutputTokens` SHALL be constants in one file of the feature, so an app can change them.
4. THE feature SHALL NOT replace the API pipeline's own rate limits and plan checks. It SHALL add to them.

### Requirement 7: Deleting

**User Story:** As a signed-in user, I want to delete a conversation, so that my chat data does not stay.

#### Acceptance Criteria

1. `chat.delete` SHALL remove a conversation and all its messages in one atomic write, only for its owner.
2. WHEN the write fails, THEN nothing SHALL be removed.
3. A deleted conversation SHALL return `not_found` from every strip.

### Requirement 8: Privacy and safety

**User Story:** As an owner, I want chats treated as private data, so that nothing leaks.

#### Acceptance Criteria

1. EVERY strip of the feature SHALL be marked `sensitive`, so no message text goes into a log entry or a report.
2. NO error message SHALL hold message text, a tool input or a tool result.
3. THE feature SHALL check ownership in a step, with `requireOwner`, on every strip that takes a conversation id.
4. THE docs SHALL state who can read stored chats: only the owning account, and no administrator through the feature.
5. THE feature SHALL NOT call a model provider directly. IT SHALL use the `llm` port, so the abilities wrapper applies.

### Requirement 9: API routes

**User Story:** As an app developer, I want JSON routes for chat, so that any front end can use it.

#### Acceptance Criteria

1. THE feature SHALL add route stubs in `feature.json` for the six strips under `/api/v1/chat`, with the verbs and paths set in the design.
2. THE routes SHALL accept a session or an API key, like the other `/api/v1` routes, and SHALL map `StepError.kind` to the HTTP status in the one place the skeleton already does.
3. THE routes SHALL return the reply and pending calls as JSON, and SHALL return no more than the strip returned.
4. THE feature SHALL add no page and no component.

### Requirement 10: Tests and docs

**User Story:** As a maintainer, I want the feature tested offline, so that it stays correct.

#### Acceptance Criteria

1. EACH strip SHALL have tests that use the `canned` adapter and the test ports from `src/test-utils/ports.ts`.
2. THE tests SHALL cover: ownership, `not_found` for a stranger, the history cut, the daily cap, a failed model call, concurrent sends, tool calls pending then results submitted, mismatched results, the round limit, delete, and that no message text reaches a log entry.
3. THE tests SHALL run with the feature on and with it off (installed off must still pass the checks).
4. `docs/` SHALL describe the feature, how to turn it on, the abilities it needs, the loop an app writes, the constants, and what is not included.
5. THE feature catalog, the conformance rules and `pnpm feature list` SHALL stay true, with the feature shown as `installed off`.

### Out of scope

- Screens and components, and mockups for them (a later spec).
- Tools. The feature gives the hook and the docs, not any tool.
- Images and PDFs in a chat.
- Streaming replies.
- Summaries of old turns, and any cut other than the last 20 messages.
- Sharing a conversation between accounts, and administrator access.
- A spend cap in money. The cap is a message count.

### Risks

- A strip is a straight chain, so the feature cannot loop. The app's route does, and it must keep the 5-round limit. A route that forgets it could run up cost. The docs and a test of the documented loop reduce this.
- A cut of 20 messages makes the model forget older turns.
- Two sends at once can race on the order number. The design must pick a way to prevent it with the `Database` port's atomic write.
- Stored chats are private data kept in the app's database. Backups and deletion rules are the app's duty.
- A disabled feature must still pass every rule, which earlier features have shown to be possible but needs care with routes and the feature list.
