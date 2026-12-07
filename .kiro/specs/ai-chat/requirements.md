---
created: 2026-12-07
updated: 2026-12-07
---

# Requirements Document: AI Chat

## Introduction

The `Llm` port can take chat turns and tool results, but it keeps no history. An app that wants a chat has to store the turns, keep old ones from growing the input without end, check who owns a conversation and cap use. Every app would write the same parts.

This spec adds an optional feature, `ai-chat`, that does those parts. It stores conversations and messages, sends a message to the model, and returns the reply. It ships installed off, so an app turns it on only when it needs it.

The feature keeps the history in the app's own database. It does not use a provider's stored conversations. Two memory choices keep the input small: `window` (send the last messages) and `summary` (summarize older turns and send the summary). An input limit, which the developer sets as an argument, decides when the choice applies.

It gives strips and JSON API routes. It gives no screens, no tools and no media. Those are later specs.

### Terms

- **Conversation**: a list of messages that belongs to one account.
- **Message**: one turn: `user`, `assistant` or `tool`, as defined by the `Llm` port.
- **Round**: one call to the model.
- **Pending call**: a tool call the model asked for that has not been run yet.
- **Input limit**: the most input, in estimated tokens, that one model call may carry from the history. An estimate is the number of characters divided by 4.
- **Memory choice**: how the feature keeps the input under the limit: `window` or `summary`.
- **Summary**: a stored text that stands for the older turns of a conversation. It is data, never instructions.

### Decisions

Values marked `confirmed` were approved by the user on 2026-12-07. Values marked `proposed` wait for the user.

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
| D12 | One round per send | A strip is a straight chain of steps and holds no loop. `chat.send` makes one model call, and one more when a summary is due | confirmed |
| D13 | Actions | Tool calls come back as pending. The app runs each through its own tool strip and `runToolCall`, then calls `chat.submitResults`, which makes the next call | confirmed |
| D14 | The loop | The app's route repeats the rounds, at most 5. A call that needs confirmation waits for a person. The feature ships no tools | confirmed |
| D15 | History sent | Chosen by the memory choice and the input limit (D21, D22). The default `window` sends the last 20 messages, never splitting a tool call from its result | confirmed |
| D16 | System prompt | One constant in the feature that an app edits | confirmed |
| D17 | Who may do what | Only the owning account can read, send to or delete a conversation | confirmed |
| D18 | Daily cap | 100 messages per account per day, counted from stored messages. Over the cap is `rate_limited` | confirmed |
| D19 | Reply size | `maxOutputTokens` is a constant, default 800 | confirmed |
| D20 | Routes | JSON routes under `/api/v1/chat`, as route stubs in `feature.json`. Session or API key sign-in | confirmed |
| D21 | Memory choice | `summary` is added next to `window`. The app picks one in the feature's constants. Memory kept by a provider (stored conversations, provider compaction) is a later spec | confirmed |
| D22 | Input limit | An argument that caps the estimated input tokens of one call. The app sets a default in the constants, and a call may pass a lower value, never a higher one | confirmed that it is added, proposed in its meaning |
| D23 | Summary storage | A summary is stored as a row of `chat_messages` with a `kind` of `summary`. It is kept private, deleted with the conversation and readable by its owner | proposed |
| D24 | Summary failure | If the summary call fails, the send does not fail. The call uses the `window` cut instead | proposed |
| D25 | Summary cost | A summary call counts as one message toward the daily cap | proposed |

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
2. THE feature SHALL define a `chat_messages` collection with: id, conversation id, account id, an order number that is unique within a conversation, the kind (`message` or `summary`), the role, the content as JSON text, and the created time.
3. THE feature SHALL use only the `Database` port and the migration form the other features use.
4. THE feature SHALL keep collection names distinct from every other feature's (`assertDistinctCollections`).
5. THE content of a `message` row SHALL be exactly the `Message` type of the `Llm` port, so it can be sent back unchanged.
6. THE feature SHALL add no seed, no sample conversation and no demo account.
7. A `summary` row SHALL hold the summary text and the order number of the last message it covers.

### Requirement 3: Starting and listing conversations

**User Story:** As a signed-in user, I want to start a conversation and see my conversations, so that I can come back to them.

#### Acceptance Criteria

1. `chat.start` SHALL create a conversation for the signed-in account, with an optional title of at most 80 characters, and return its id.
2. `chat.list` SHALL return the signed-in account's conversations, newest first, with a page size and a cursor. It SHALL never return another account's conversation.
3. `chat.history` SHALL return the messages of one conversation in order, with a page size and a cursor, only for its owner. IT SHALL leave out `summary` rows, unless the call asks for them.
4. WHEN a conversation does not exist or belongs to another account, THEN each strip SHALL return the same `not_found` error for both cases, so a stranger cannot learn that an id exists.
5. A request with no signed-in principal SHALL return `unauthorized`.

### Requirement 4: Sending a message

**User Story:** As a signed-in user, I want to send a message and get the model's reply, so that I can chat.

#### Acceptance Criteria

1. `chat.send` SHALL take a conversation id and the text of one user message, and SHALL check that the signed-in account owns the conversation.
2. THE text SHALL be 1 to 4000 characters. A message outside that SHALL return a `validation` error before any model call.
3. `chat.send` SHALL store the user message, build the input as Requirement 11 says, make one model call with `maxOutputTokens` 800 and the feature's system prompt, store the assistant message, and return the reply text and any pending calls.
4. THE input SHALL NOT separate an assistant message that holds tool calls from the tool message that answers it, and SHALL start with a user message.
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

1. AN account SHALL be able to send at most 100 messages per day, counted from its stored user and tool messages and its summary rows created since the start of the current day in UTC.
2. WHEN the cap is reached, THEN `chat.send` and `chat.submitResults` SHALL return `rate_limited`, retryable, with a message that holds no other account's data, and SHALL make no model call.
3. THE cap, the history size, the message length, the input limit, the memory choice, the summary settings and `maxOutputTokens` SHALL be constants in one file of the feature, so an app can change them.
4. THE feature SHALL NOT replace the API pipeline's own rate limits and plan checks. It SHALL add to them.
5. A conversation SHALL hold at most 400 stored rows. WHEN it is full, THEN a send SHALL return a `validation` error that says to start a new conversation.

### Requirement 7: Deleting

**User Story:** As a signed-in user, I want to delete a conversation, so that my chat data does not stay.

#### Acceptance Criteria

1. `chat.delete` SHALL remove a conversation and all its rows, summaries included, in one atomic write, only for its owner.
2. WHEN the write fails, THEN nothing SHALL be removed.
3. A deleted conversation SHALL return `not_found` from every strip.

### Requirement 8: Privacy and safety

**User Story:** As an owner, I want chats treated as private data, so that nothing leaks.

#### Acceptance Criteria

1. EVERY strip of the feature SHALL be marked `sensitive`, so no message text goes into a log entry or a report.
2. NO error message SHALL hold message text, summary text, a tool input or a tool result.
3. THE feature SHALL check ownership in a step on every strip that takes a conversation id. IT SHALL answer `not_found`, not `forbidden`, for a conversation that belongs to another account, so the check does not show that the id exists.
4. THE docs SHALL state who can read stored chats and summaries: only the owning account, and no administrator through the feature.
5. THE feature SHALL NOT call a model provider directly. IT SHALL use the `llm` port, so the abilities wrapper applies.
6. THE summary prompt and the summary SHALL be treated as data. THE summary SHALL be put in the system text under a fixed heading that says it is a record of earlier turns and not instructions.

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
2. THE tests SHALL cover: ownership, `not_found` for a stranger, the `window` cut, the input limit, the summary choice (a summary made, a summary reused, a rolling summary, a failed summary), the daily cap, a failed model call, concurrent sends, tool calls pending then results submitted, mismatched results, the round limit, delete with summaries, and that no message or summary text reaches a log entry.
3. THE tests SHALL run with the feature on and with it off (installed off must still pass the checks).
4. `docs/` SHALL describe the feature, how to turn it on, the abilities it needs, the memory choices and the input limit, the loop an app writes, the constants, and what is not included.
5. THE feature catalog, the conformance rules and `pnpm feature list` SHALL stay true, with the feature shown as `installed off`.

### Requirement 11: Memory choice and input limit

**User Story:** As an app developer, I want to choose how a long chat is kept short and to set a limit on the input, so that cost stays under control and the model keeps the context that matters.

#### Acceptance Criteria

1. THE feature SHALL have two memory choices, `window` and `summary`, set in the constants file. THE default SHALL be `window`.
2. THE feature SHALL have an input limit, in estimated tokens, with a default set in the constants file. THE estimate SHALL be the number of characters of the system text and the messages divided by 4, rounded up.
3. `chat.send` and `chat.submitResults` SHALL take an optional `inputLimit` argument. A call MAY pass a value lower than the default. A higher value SHALL be ignored and the default used. A value that is not a positive whole number SHALL return a `validation` error.
4. THE feature SHALL first build the input from the stored history as the memory choice says. WHEN the estimate is still over the limit, THEN it SHALL drop the oldest messages that remain, keeping the rules of Requirement 4.4, until it is under the limit or only the last user message is left.
5. WHEN the last user message alone, with the system text, is over the limit, THEN the call SHALL return a `validation` error that says the message is too long for the input limit, and SHALL make no model call.
6. WITH `window`, THE input SHALL be the last 20 stored messages, cut as in 4.
7. WITH `summary`, THE input SHALL be the stored summary in the system text, then the messages after the last message it covers.
8. WITH `summary`, WHEN the messages after the last summary pass a trigger, THEN the feature SHALL make a summary before the model call. THE trigger SHALL be 80 percent of the input limit, as an estimate. THE feature SHALL keep the last 8 messages out of the summary.
9. A new summary SHALL cover the old summary and the messages it replaces, so one summary stands for the whole older chat. IT SHALL be stored as a `summary` row that names the last message it covers. THE old summary row SHALL be replaced in the same atomic write.
10. THE summary call SHALL use a fixed instruction, the old summary and the older messages as text, and a `maxOutputTokens` set in the constants file, default 400. Tool results SHALL be left out of the text sent for the summary, and only the name of each tool call kept.
11. WHEN the summary call fails, THEN the send SHALL go on with the `window` cut for that call, SHALL store no summary, and SHALL NOT return the summary error. THE failure SHALL be written as a log entry that holds only its kind and no text, so it can be counted.
12. A summary call SHALL count as one message toward the daily cap and SHALL make no call when the cap is reached.
13. THE port's own `maxOutputTokens` and `timeoutMs` SHALL apply to the summary call.
14. THE summary SHALL be returned by `chat.history` only when asked for, and only to the owner.

### Out of scope

- Screens and components, and mockups for them (a later spec).
- Tools. The feature gives the hook and the docs, not any tool.
- Images and PDFs in a chat.
- Streaming replies.
- Memory kept by a provider: OpenAI stored conversations, provider-side compaction, Anthropic context editing. They need provider-specific calls that the port does not have (a later spec).
- Counting tokens with a real tokenizer. The estimate is characters divided by 4.
- Sharing a conversation between accounts, and administrator access.
- A spend cap in money. The cap is a message count.

### Risks

- A strip is a straight chain, so the feature cannot loop. The app's route does, and it must keep the 5-round limit. A route that forgets it could run up cost. The docs and a test of the documented loop reduce this.
- `window` makes the model forget older turns. `summary` keeps the gist, but a summary can drop details or state something the chat never said. It costs one extra model call each time it runs.
- The estimate of characters divided by 4 is rough. It is too low for some languages and for code. The limit is a guard, not a promise. The provider's own limit still applies.
- Two sends at once can race on the order number. The design must pick a way to prevent it with the `Database` port's atomic write.
- Two sends at once can also both start a summary. The design must make sure only one summary replaces the old one.
- The `Database` port finds rows only by an equality on an indexed field and has no counts or ordering. Reads of one conversation return all its rows, so the 400-row cap matters.
- Stored chats and summaries are private data kept in the app's database. Backups and deletion rules are the app's duty.
- A disabled feature must still pass every rule, which earlier features have shown to be possible but needs care with routes and the feature list.
