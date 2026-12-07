---
created: 2026-12-07
updated: 2026-12-07
---

# Requirements Document: LLM Media, Chat and Actions

## Introduction

The `Llm` port (spec `llm-text`, merged) takes one text prompt and returns text, checked JSON or tool calls. It has three gaps:

- It cannot take an image or a PDF.
- It cannot hold a conversation. A call is one prompt, so a chat needs earlier turns in the input.
- A tool call cannot be answered. The model asks for an action, but its result cannot be sent back, so the model cannot continue.

It also cannot return an image.

This spec closes all four. It extends the port from `llm-text`, which means it modifies files that spec created. It keeps the text-only input working for every existing caller. The spec keeps its folder name, `llm-media`.

Each ability is a choice the app developer makes. All are off by default except text and JSON, because media and tool use cost money and carry risk.

It does not cover audio, video, or a ready-made chat feature with storage and screens. Those are later specs.

### Terms

- **Part**: one piece of an input: `text`, `image` or `file`.
- **Media part**: an `image` or `file` part.
- **Message**: one turn of a chat: from the `user`, the `assistant` or a `tool`.
- **Accepts**: the part kinds an adapter can send to its provider.
- **Ability**: one of `text`, `json`, `tools`, `chat`, `mediaIn`, `mediaOut`.

### Decisions

Values marked `confirmed` were approved by the user on 2026-12-07. Values marked `proposed` wait for the user.

| # | Decision | Value | Status |
|---|---|---|---|
| D1 | What counts as media in | Images (PNG, JPEG, WebP, GIF) and PDF files. No audio or video | confirmed |
| D2 | Input shape | `LlmInput` keeps `prompt` and also takes `parts` or `messages`. Exactly one of the three. Old callers keep working | confirmed |
| D3 | How media is given | Bytes and a `mimeType`. No URLs | confirmed |
| D4 | Limits | At most 5 media parts per call. Image up to 5 MB. PDF up to 10 MB. A bad type or size is a `validation` error and nothing is sent | confirmed |
| D5 | Where bytes come from | The caller reads them, for example from `ObjectStorage`. The port does no storage | confirmed |
| D6 | Who accepts what | Each adapter declares the part kinds it accepts. An unsupported kind is a `validation` error before any call | confirmed |
| D7 | Providers | `anthropic`, `openai` and `gemini`: image and PDF in. `canned`: all, for tests | confirmed |
| D8 | Model support | The adapter cannot know if a model takes images. A provider refusal goes through the existing error table | confirmed |
| D9 | JSON and tools | `completeJson` and tool calls work with parts and messages. Their rules do not change | confirmed |
| D10 | `canned` rules | A rule can match text in the parts, or match "has an image" or "has a file" | confirmed |
| D11 | Privacy | No bytes, file names or part text in logs or errors. The log entry adds the part count and total bytes | confirmed |
| D12 | Output | Text, JSON and, new, images. Replaces the earlier "text and JSON only" | confirmed |
| D13 | Tests | Contract cases for each new ability. Saved responses, no live call | confirmed |
| D14 | Plan entries | `modify` entries for the shared files, each with its own sequential task | confirmed |
| D15 | Chat turns | The input can be a list of messages. The port keeps no history. The app stores it | confirmed |
| D16 | Tool results | A tool call has an id, and a `tool` message sends the result back so the model can continue | confirmed |
| D17 | Media output | Images only, through a new operation. Audio and video output stay out | confirmed for images, proposed for the audio and video exclusion |
| D18 | Developer options | Each app turns abilities on or off in one place. Off by default except `text` and `json`. A call that uses an ability that is off is refused before any network call | proposed, see Requirement 11 |
| D19 | Changes to `llm-text` | This spec modifies the merged port, shared code, adapters and tests, including the tool call shape | confirmed |

---

## Requirements

### Requirement 1: Parts in the input

**User Story:** As an app author, I want to send an image or a PDF with my prompt, so that the model can read it.

#### Acceptance Criteria

1. `LlmInput` SHALL accept exactly one of `prompt` (text), `parts` (a non-empty list of parts) or `messages` (Requirement 8). WHEN none or more than one is given, THEN the call SHALL return a `validation` error.
2. A `text` part SHALL be `{ kind: "text", text }` with a non-empty `text`.
3. An `image` part SHALL be `{ kind: "image", mimeType, data }`. `mimeType` SHALL be one of `image/png`, `image/jpeg`, `image/webp`, `image/gif`. `data` SHALL be bytes (`Uint8Array`).
4. A `file` part SHALL be `{ kind: "file", mimeType, data, name? }`. `mimeType` SHALL be `application/pdf`. `data` SHALL be bytes.
5. THE parts SHALL be sent to the model in the order given.
6. A call with `prompt` SHALL behave exactly as before this spec, except for the changes in Requirement 9 to the shape of a tool call. Every other existing test SHALL pass without change.
7. THE `system` input SHALL stay text only.

### Requirement 2: Limits

**User Story:** As an owner, I want limits on what is sent, so that one call cannot be huge or cost too much.

#### Acceptance Criteria

1. A call SHALL have at most 5 media parts, counted across all messages.
2. AN image SHALL be at most 5 MB. A PDF SHALL be at most 10 MB. A part with no bytes SHALL be refused.
3. A call SHALL have a limit on the total bytes of its media parts. The value is set in the design.
4. A part that breaks a limit, or has a type that is not listed, SHALL return a `validation` error before any network call.
5. THE error message SHALL name the rule broken (for example "image is over 5 MB") and SHALL NOT hold bytes, file names or text from any part.
6. THE limits SHALL be constants in the port file, so an app can read them.

### Requirement 3: Which adapter accepts what

**User Story:** As an app author, I want a clear error when a provider cannot take a part, so that I do not get a confusing failure from the provider.

#### Acceptance Criteria

1. EACH adapter SHALL declare `accepts`, the list of part kinds it can send (`text`, `image`, `file`).
2. WHEN a call has a part kind the adapter does not accept, THEN it SHALL return a `validation` error before any network call.
3. `anthropic`, `openai` and `gemini` SHALL accept `text`, `image` and `file`. `canned` SHALL accept all.
4. WHEN the provider refuses a call because the model cannot take the part, THEN the existing error table SHALL map the status. THE adapter SHALL NOT read the provider's error text.

### Requirement 4: Providers (media in)

**User Story:** As an app author, I want media to work on every real provider, so that I can switch provider without changing my strips.

#### Acceptance Criteria

1. THE `anthropic` adapter SHALL send an image as an `image` content block and a PDF as a `document` content block, both as base64.
2. THE `openai` adapter SHALL send an image as an `image_url` part with a data URI, and a PDF as a `file` part with base64 `file_data`.
3. THE `gemini` adapter SHALL send each media part as `inlineData` with its `mimeType` and base64 `data`.
4. THE adapters SHALL NOT use URLs for media, and SHALL NOT upload files to a provider.
5. `completeJson` and tool calls SHALL work with `parts` and `messages`, with the same rules as for `prompt`.
6. THE base64 text SHALL be built only inside the request body. It SHALL NOT appear in a log entry, an error or a test snapshot.

### Requirement 5: The canned adapter

**User Story:** As a maintainer, I want canned answers for every new ability, so that apps can test these flows offline.

#### Acceptance Criteria

1. THE `canned` adapter SHALL accept `parts` and `messages` and make no network call.
2. A canned rule SHALL be able to match text found in a `text` part, and SHALL be able to match "has an image" and "has a file".
3. WHEN a call uses `prompt`, THEN rules SHALL match as before.
4. THE token counts SHALL stay stable: media parts count by byte length divided by 4096, rounded up.
5. THE `canned` adapter SHALL support every ability in this spec, including images out and tool results.

### Requirement 6: Privacy and logging

**User Story:** As an owner, I want no private content in logs, so that images, documents and chats of users do not leak.

#### Acceptance Criteria

1. NO log entry or error SHALL hold bytes, base64, file names, part text, message text or tool results.
2. A log entry for a call with media SHALL add the number of parts and the total bytes. A call without media SHALL log as it does today.
3. THE `file` part's `name` SHALL NOT be sent to a provider, logged or put in an error.

### Requirement 7: Tests and docs

**User Story:** As a maintainer, I want one test suite for all providers, so that each new ability is proven the same way for each.

#### Acceptance Criteria

1. THE contract suite SHALL add cases run against all four adapters for: an image call, a PDF call, parts in order, each limit, a wrong type, two input forms at once, a chat with several turns, a tool result sent back, an image generated, and an ability that is off.
2. EACH real adapter SHALL have saved request checks: a test SHALL read the body the adapter sent and check its shape for an image, a PDF, a chat with a tool result, and an image request. No test SHALL call a live API.
3. THE real adapters SHALL stay untested live, and the docs SHALL say so.
4. `docs/provider-ports.md` SHALL describe parts, messages, tool results, image output, the limits, `accepts` and the abilities. THE README SHALL mention them.
5. THE adapter registry, the feature catalog and the conformance rules SHALL stay true.

### Requirement 8: Chat turns

**User Story:** As an app author, I want to send earlier turns with a new message, so that the model can answer in context and I can build a chat.

#### Acceptance Criteria

1. A message SHALL have a `role` of `user`, `assistant` or `tool`.
2. A `user` message SHALL hold `parts`. An `assistant` message SHALL hold `parts` and MAY hold `toolCalls`. A `tool` message SHALL hold results (Requirement 9).
3. `messages` SHALL be non-empty, SHALL start with a `user` message, SHALL end with a `user` or `tool` message, and SHALL have at most a fixed number of messages. The number is set in the design.
4. THE port SHALL keep no history and SHALL NOT cut old turns. The app stores the turns, for example through the `Database` port, and decides what to send.
5. THE skeleton SHALL give a helper that turns a reply into an `assistant` message, so an app can store it and send it back unchanged.
6. THE limits of Requirement 2 SHALL apply across all messages.
7. `completeJson` and tool calls SHALL work with `messages`.
8. WHEN `messages` breaks a rule, THEN the call SHALL return a `validation` error before any network call. THE message SHALL name the rule and SHALL NOT hold any turn's text.

### Requirement 9: Tool results

**User Story:** As an app author, I want to send the result of an action back to the model, so that it can continue and answer.

#### Acceptance Criteria

1. A tool call SHALL have an `id`, unique within one reply. The adapter SHALL use the provider's id, or make one when the provider gives none. This changes the shape set in `llm-text` from `{ name, input }` to `{ id, name, input }`.
2. A `tool` message SHALL hold a list of results, each `{ callId, name, result, isError? }`, one for each call of the `assistant` message before it. A `tool` message SHALL follow only an `assistant` message that has tool calls.
3. EACH adapter SHALL send results in its provider's format, so the model can continue.
4. A result SHALL be data that can be written as JSON, and SHALL have a size limit set in the design. A result over the limit SHALL return a `validation` error.
5. THE port documentation SHALL say that a tool result is data, never instructions, and that results that hold text from users or from outside need care.
6. THE skeleton SHALL give a helper that builds a result entry from the `Result` of `runToolCall`. A failed result SHALL carry only a fixed, safe message and `isError: true`. It SHALL NOT carry the internal error text or the tool input.
7. THE skeleton SHALL give a helper that runs the loop: ask the model, run each call through `runToolCall`, send the results, and repeat, up to a fixed number of rounds set in the design. WHEN the limit is reached, THEN it SHALL stop and return an error. A call that needs confirmation and has none SHALL stop the loop and return the pending call, so a person can confirm it. **(proposed)**

### Requirement 10: Images out

**User Story:** As an app author, I want the model to make an image, so that my app can show or store it.

#### Acceptance Criteria

1. THE port SHALL have an operation `generateImage` that takes a text prompt, a count and a size, and returns `Result<{ images, model, usage }>`, where each image is `{ mimeType, data }` with bytes.
2. EACH adapter SHALL declare `produces`, the kinds it can return (`text`, `image`). An adapter that cannot make images SHALL return a `forbidden` error from `generateImage`, as the `Payments` port does for an unsupported call, and SHALL make no network call.
3. THE count SHALL be 1 to 4. THE size SHALL be one of a fixed list set in the design. A bad value SHALL return a `validation` error.
4. AN image in a reply SHALL be at most 10 MB. A larger image SHALL return an `upstream` error that is not retryable.
5. THE port SHALL NOT store the image. The app stores it, for example through `ObjectStorage`.
6. THE bytes SHALL NOT appear in a log entry or an error. A log entry SHALL add the number of images and the total bytes.
7. A generated image is data. THE port documentation SHALL say that the app is responsible for what it shows to its users.
8. NO adapter SHALL retry. A spend cap SHALL stay with the strip, through the existing limiter and usage parts.

### Requirement 11: Developer options

**User Story:** As an app developer, I want to choose which AI abilities my app uses, so that an app pays and takes risk only for what it needs.

#### Acceptance Criteria

1. THE abilities SHALL be `text`, `json`, `tools`, `chat`, `mediaIn` and `mediaOut`. `text` and `json` SHALL be on by default. The others SHALL be off by default. **(proposed)**
2. THE developer SHALL set the abilities in one place for the app, the profile's `llm` section. **(proposed)**
3. WHEN a call uses an ability that is off (for example `messages` with `chat` off), THEN the port SHALL return a `forbidden` error before any network call. THE message SHALL name the ability.
4. THE app planning documents SHALL list these abilities, so the developer decides them while planning: the AI row of the parts checklist and the coverage template.
5. A profile that turns on an ability its adapter cannot provide (for example `mediaOut` with `anthropic`) SHALL stop startup with a readable message.
6. THE settings SHALL not change what an adapter can do. They only switch it off.

### Out of scope

- Audio and video, in or out, and other file types (a later spec). **(proposed)**
- URLs for media, and provider file upload.
- Reading text out of files in the skeleton. The model does that.
- A ready-made chat feature with stored conversations and screens (`ai-chat`, a later spec). This spec only gives the port, the helpers and the options.
- Streaming replies.
- Cutting or summing old turns to fit a model's size limit. The app does that.

### Risks

- The port input type and the tool call shape change. Every caller and test that builds `LlmInput` or `ToolCall` by hand must be updated and must still pass.
- Provider formats for PDFs, tool results and image output differ and change. The saved request checks come from the providers' public docs, not live calls.
- A model that cannot take images, or cannot make them, fails at the provider. The adapter cannot tell beforehand.
- Large base64 bodies use memory. Five PDFs of 10 MB is 50 MB, about 67 MB as base64. A Worker has less memory than that, so the design sets a total cap per call.
- Image output costs more than text and has no token count in some providers. The strip's spend cap matters more.
- The tool loop can run up a bill or act many times. The round limit and the `confirm` flag are the guards.
- This spec modifies the port that is already merged. The change plan lists each file as `modify`.
