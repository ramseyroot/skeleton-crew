---
created: 2026-12-07
updated: 2026-12-07
---

# Requirements Document: LLM Media

## Introduction

The `Llm` port (spec `llm-text`) takes a text prompt. Apps also need to send an image or a PDF with the prompt, for example a photo of a receipt or a scanned form.

This spec lets a call carry parts: text, images and PDF files. It covers the three real adapters (`anthropic`, `openai`, `gemini`) and `canned`. It keeps the text-only input working for every existing caller.

It does not cover audio, video or making images. Audio would be a third spec, because its limits and provider formats differ.

### Terms

- **Part**: one piece of the input: `text`, `image` or `file`.
- **Media part**: an `image` or `file` part.
- **Accepts**: the part kinds an adapter says it can send to its provider.

### Decisions

All values below were approved by the user on 2026-12-07 (`confirmed`).

| # | Decision | Value | Status |
|---|---|---|---|
| D1 | What counts as media | Images (PNG, JPEG, WebP, GIF) and PDF files. No audio or video | confirmed |
| D2 | Input shape | `LlmInput` keeps `prompt` and also takes `parts`. One of the two, not both. Old callers keep working | confirmed |
| D3 | How media is given | Bytes and a `mimeType`. No URLs | confirmed |
| D4 | Limits | At most 5 media parts per call. Image up to 5 MB. PDF up to 10 MB. A bad type or size is a `validation` error and nothing is sent | confirmed |
| D5 | Where bytes come from | The caller reads them, for example from `ObjectStorage`. The port does no storage | confirmed |
| D6 | Who accepts what | Each adapter declares the part kinds it accepts. An unsupported kind is a `validation` error before any call | confirmed |
| D7 | Providers | `anthropic`, `openai` and `gemini`: image and PDF. `canned`: all, for tests | confirmed |
| D8 | Model support | The adapter cannot know if a model takes images. A provider refusal goes through the existing error table | confirmed |
| D9 | JSON and tools | `completeJson` and tool calls work with parts. Their rules do not change | confirmed |
| D10 | `canned` rules | A rule can match text in the parts, or match "has an image" or "has a file" | confirmed |
| D11 | Privacy | No bytes, file names or part text in logs or errors. The log entry adds the part count and total bytes | confirmed |
| D12 | Output | Text and JSON only. No image creation | confirmed |
| D13 | Tests | Contract cases for image, PDF, too big, wrong type and unsupported kind. Saved responses, no live call | confirmed |
| D14 | Plan entries | `modify` entries for the shared files, each with its own sequential task | confirmed |

---

## Requirements

### Requirement 1: Parts in the input

**User Story:** As an app author, I want to send an image or a PDF with my prompt, so that the model can read it.

#### Acceptance Criteria

1. `LlmInput` SHALL accept either `prompt` (text) or `parts` (a non-empty list of parts). WHEN both or neither are given, THEN the call SHALL return a `validation` error.
2. A `text` part SHALL be `{ kind: "text", text }` with a non-empty `text`.
3. An `image` part SHALL be `{ kind: "image", mimeType, data }`. `mimeType` SHALL be one of `image/png`, `image/jpeg`, `image/webp`, `image/gif`. `data` SHALL be bytes (`Uint8Array`).
4. A `file` part SHALL be `{ kind: "file", mimeType, data, name? }`. `mimeType` SHALL be `application/pdf`. `data` SHALL be bytes.
5. THE parts SHALL be sent to the model in the order given.
6. A call with `prompt` SHALL behave exactly as before this spec. Every existing test of the port and the adapters SHALL pass without change.
7. THE `system` input SHALL stay text only.

### Requirement 2: Limits

**User Story:** As an owner, I want limits on what is sent, so that one call cannot be huge or cost too much.

#### Acceptance Criteria

1. A call SHALL have at most 5 media parts.
2. AN image SHALL be at most 5 MB. A PDF SHALL be at most 10 MB. A part with no bytes SHALL be refused.
3. A part that breaks a limit, or has a type that is not listed, SHALL return a `validation` error before any network call.
4. THE error message SHALL name the rule broken (for example "image is over 5 MB") and SHALL NOT hold bytes, file names or text from any part.
5. THE limits SHALL be constants in the port file, so an app can read them.

### Requirement 3: Which adapter accepts what

**User Story:** As an app author, I want a clear error when a provider cannot take a part, so that I do not get a confusing failure from the provider.

#### Acceptance Criteria

1. EACH adapter SHALL declare `accepts`, the list of part kinds it can send (`text`, `image`, `file`).
2. WHEN a call has a part kind the adapter does not accept, THEN it SHALL return a `validation` error before any network call.
3. `anthropic`, `openai` and `gemini` SHALL accept `text`, `image` and `file`. `canned` SHALL accept all.
4. WHEN the provider refuses a call because the model cannot take the part, THEN the existing error table SHALL map the status. THE adapter SHALL NOT read the provider's error text.

### Requirement 4: Providers

**User Story:** As an app author, I want media to work on every real provider, so that I can switch provider without changing my strips.

#### Acceptance Criteria

1. THE `anthropic` adapter SHALL send an image as an `image` content block and a PDF as a `document` content block, both as base64.
2. THE `openai` adapter SHALL send an image as an `image_url` part with a data URI, and a PDF as a `file` part with base64 `file_data`.
3. THE `gemini` adapter SHALL send each media part as `inlineData` with its `mimeType` and base64 `data`.
4. THE adapters SHALL NOT use URLs for media, and SHALL NOT upload files to a provider.
5. `completeJson` and tool calls SHALL work with `parts`, with the same rules as for `prompt`.
6. THE base64 text SHALL be built only inside the request body. It SHALL NOT appear in a log entry, an error or a test snapshot.

### Requirement 5: The canned adapter

**User Story:** As a maintainer, I want canned answers for media calls, so that apps can test media flows offline.

#### Acceptance Criteria

1. THE `canned` adapter SHALL accept `parts` and make no network call.
2. A canned rule SHALL be able to match text found in a `text` part, and SHALL be able to match "has an image" and "has a file".
3. WHEN a call uses `prompt`, THEN rules SHALL match as before.
4. THE token counts SHALL stay stable: media parts count by byte length divided by 4096, rounded up.

### Requirement 6: Privacy and logging

**User Story:** As an owner, I want no private content in logs, so that images and documents of users do not leak.

#### Acceptance Criteria

1. NO log entry or error SHALL hold bytes, base64, file names or part text.
2. A log entry for a call with parts SHALL add the number of parts and the total bytes. It SHALL keep the fields it has today.
3. THE `file` part's `name` SHALL NOT be sent to a provider, logged or put in an error.

### Requirement 7: Tests and docs

**User Story:** As a maintainer, I want one test suite for all providers, so that media support is proven the same way for each.

#### Acceptance Criteria

1. THE contract suite SHALL add cases run against all four adapters: an image call, a PDF call, a mix of text and image in order, more than 5 media parts, an image over 5 MB, a PDF over 10 MB, a wrong type, both `prompt` and `parts`, and an unsupported kind.
2. EACH real adapter SHALL have saved request checks: a test SHALL read the body the adapter sent and check its shape for an image and a PDF. No test SHALL call a live API.
3. THE real adapters SHALL stay untested live, and the docs SHALL say so.
4. `docs/provider-ports.md` SHALL describe parts, the limits and the `accepts` list. THE README SHALL mention media.
5. THE adapter registry, the feature catalog and the conformance rules SHALL stay true.

### Out of scope

- Audio, video and other file types (a later spec).
- URLs for media, and provider file upload.
- Making images or files.
- Reading text out of files in the skeleton. The model does that.

### Risks

- The port input type changes. Every caller and test that builds `LlmInput` by hand must still compile and pass.
- Provider formats for PDFs differ and change. The saved request checks come from the providers' public docs, not live calls.
- A model that cannot take images fails at the provider. The adapter cannot tell beforehand.
- Large base64 bodies use memory. The limits cap this at 5 media parts, so 50 MB of bytes in the worst case (five PDFs), about 67 MB as base64. A Worker has less memory than that, so the design must decide whether to also cap the total size per call.
