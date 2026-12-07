---
created: 2026-12-07
updated: 2026-12-07
---

# Requirements Document: LLM Text

## Introduction

The skeleton has no AI port. `cargolinq` has an `Llm` port with two adapters (`canned`, `anthropic`) that only turns a prompt into text. Apps built from the skeleton need more: more providers, replies in a shape the app defines, and replies that ask for an action.

This spec moves the `Llm` port into the skeleton and extends it. It covers text only. A later spec, `llm-media`, adds images and files.

This spec adds four providers (`canned`, `anthropic`, `openai`, `gemini`), a `completeJson` operation that returns checked JSON, and a tool-call shape that lets a reply ask for an action. It does not run any action. A strip does, under rules set here.

### Terms

- **Port**: the interface in `src/ports/llm.ts`.
- **Adapter**: one provider's implementation in `src/adapters/llm/<name>/`.
- **Reply schema**: a Zod schema an app writes for the replies it wants, for example blocks such as `text`, `list`, `card` and `action`. The skeleton holds no reply format.
- **Tool**: an action the app offers the model: a name, a description and an input schema.
- **Tool call**: the model's request to use a tool. It is data. It runs nothing.

### Decisions

All values below were approved by the user on 2026-12-07 (`confirmed`).

| # | Decision | Value | Status |
|---|---|---|---|
| D1 | Number of specs | Two: `llm-text` now, `llm-media` later | confirmed |
| D2 | Providers | `canned`, `anthropic`, `openai`, `gemini`, all through `fetch`, no provider package | confirmed |
| D3 | Model | Name comes from `LLM_MODEL`. The docs recommend a cheap Haiku-class model for prod. No default name in code | confirmed |
| D4 | Operations | `complete` stays. New `completeJson` takes a Zod schema and returns checked JSON | confirmed |
| D5 | App formatting | Each app writes its own reply schema. The skeleton holds no format. The app's UI draws the blocks | confirmed |
| D6 | Bad JSON | One typed error, `invalid_output`. No retry in the adapter. The strip decides | confirmed |
| D7 | Actions | The port takes a list of tools and returns tool calls as data. It runs nothing | confirmed |
| D8 | Who runs an action | A strip, only for a tool on its allowed list, and only when the input passes the tool's schema | confirmed |
| D9 | Risky actions | A tool marked `confirm` needs a person's yes before it runs. Any tool that writes is `confirm` by default | confirmed |
| D10 | Safety | Model output is data, never instructions. No prompt or reply text in logs or errors. Each reply reports its tokens | confirmed |
| D11 | `llm-media` | Later spec. Replaces the plain prompt with parts (`text`, `image`, `file`) | confirmed |
| D12 | Location | `src/ports/llm.ts`, adapters in `src/adapters/llm/<name>/`, one contract suite for all adapters | confirmed |
| D13 | Registry | One line per adapter in the adapter registry | confirmed |

---

## Requirements

### Requirement 1: The port

**User Story:** As an app author, I want one `Llm` port that every provider fits, so that I can switch provider without changing my strips.

#### Acceptance Criteria

1. THE port SHALL have operations `complete`, `completeJson` and `name`.
2. `complete` SHALL take `{ system?, prompt, maxOutputTokens, timeoutMs, tools? }` and return `Result<{ text, toolCalls, model, usage }>`. `toolCalls` SHALL be an empty list when the model asks for none.
3. `usage` SHALL be `{ inputTokens, outputTokens }`.
4. `timeoutMs` SHALL default to 8000 and SHALL be a positive integer. `maxOutputTokens` SHALL be a positive integer. A bad input SHALL return a `validation` error.
5. THE port SHALL NOT parse the text, run a tool or act on any reply. The caller does.
6. THE port documentation SHALL say that model output is data, never instructions.

### Requirement 2: Checked JSON

**User Story:** As an app author, I want replies in a shape my app defines, so that my UI can draw them with formatting that fits my app.

#### Acceptance Criteria

1. `completeJson` SHALL take the same input as `complete` plus a Zod `schema`, and return `Result<{ value, model, usage }>` where `value` has passed the schema.
2. EACH adapter SHALL ask the provider for JSON in the way that provider supports, and SHALL check the result against the schema itself.
3. WHEN the reply is not JSON, or does not pass the schema, THEN `completeJson` SHALL return an `invalid_output` error, not retryable. The error message SHALL NOT contain the reply text.
4. THE skeleton SHALL define no reply format. An app defines its reply schema in its own feature.
5. THE port documentation SHALL include one example of an app reply schema with block kinds, for apps to copy.

### Requirement 3: Tool calls

**User Story:** As an app author, I want the model to be able to ask for an action, so that an AI can do things in my app under my rules.

#### Acceptance Criteria

1. A tool SHALL have `name`, `description`, `inputSchema` (Zod) and `confirm` (true or false).
2. WHEN `tools` is given, THEN each adapter SHALL pass them to its provider in the provider's own format, and SHALL map the provider's tool calls to `{ name, input }` in `toolCalls`.
3. THE port SHALL NOT run a tool. A tool call is data.
4. A tool call for a name that is not in `tools` SHALL be dropped by the adapter and counted in `usage.droppedToolCalls`.
5. A tool's `confirm` SHALL be `true` unless the tool is declared read-only. A tool that is not declared read-only SHALL NOT be allowed with `confirm: false`.

### Requirement 4: Running an action safely

**User Story:** As an app author, I want a fixed way to run a tool call, so that no model can do more than my strip allows.

#### Acceptance Criteria

1. THE skeleton SHALL provide one function, `runToolCall`, that a strip uses to run a tool call. It SHALL run the call only when: the tool is on the strip's allowed list, the input passes the tool's schema, and, when `confirm` is true, a confirmation was given.
2. WHEN a check fails, THEN `runToolCall` SHALL return a typed error and run nothing.
3. A tool SHALL run only as a step that the strip lists, so permissions and budgets still apply.
4. `runToolCall` SHALL not run on behalf of a user other than the strip's principal.

### Requirement 5: Providers

**User Story:** As an app author, I want several providers, so that I can pick for cost and quality.

#### Acceptance Criteria

1. THE `canned` adapter SHALL make no network call, SHALL return fixed text, fixed JSON and fixed tool calls chosen by rules given at creation, and SHALL give the same output for the same input.
2. THE `canned` adapter SHALL be creatable so that a chosen input fails with a chosen error kind.
3. THE `anthropic`, `openai` and `gemini` adapters SHALL call their provider with `fetch`, so they run on Cloudflare Workers, and SHALL NOT use a provider package.
4. THE model name and the API key SHALL come from config (`LLM_MODEL` and a key setting). There SHALL be no model name and no key in code.
5. WHEN the model name or key is missing, THEN an adapter SHALL return an error at creation, not at the first call.
6. NO adapter SHALL retry. The caller decides.
7. AN adapter SHALL stop a call at `timeoutMs` and return a retryable `network` error.
8. `canned` SHALL be the adapter for `local`, `dev` and tests. The other three SHALL be allowed in `prod` only, by the profile rules.

### Requirement 6: Error mapping

**User Story:** As a maintainer, I want every provider failure mapped to one error kind, so that strips handle errors the same way for all providers.

#### Acceptance Criteria

1. EACH real adapter SHALL map provider failures to `ErrorKind` through a table with one test per row.
2. THE table SHALL cover: bad key, rate limited, provider down, timeout, bad request, unreadable reply, and `invalid_output`.
3. A rate-limit or provider-down failure SHALL be `retryable: true`. A bad key, a bad request and `invalid_output` SHALL be `retryable: false`.
4. A user-facing message SHALL never contain provider text.

### Requirement 7: Safety

**User Story:** As an owner, I want no secret or private text to leak, so that using AI does not expose users.

#### Acceptance Criteria

1. THE API key SHALL never appear in a log entry, an error message or a test snapshot.
2. A log entry for a call SHALL carry the adapter name, the model, the token counts and the duration. It SHALL NOT carry the prompt, the reply or tool inputs.
3. A spend cap per user SHALL NOT be part of the port. It belongs to the strip, through the existing limiter and usage parts.

### Requirement 8: Tests and docs

**User Story:** As a maintainer, I want one test suite for all providers, so that a new provider is proven the same way.

#### Acceptance Criteria

1. ONE contract suite in `src/adapters/llm/contract.test.ts` SHALL run against all four adapters for `complete`, `completeJson` and tool calls.
2. THE real adapters SHALL be tested against saved responses. No test SHALL call a live API.
3. A live check MAY be done once per provider with a key the owner gives. Without a key the adapter stays untested live, and the docs SHALL say so.
4. `docs/provider-ports.md` SHALL list the `Llm` port, its four adapters and the decisions above. The README SHALL list the port.
5. THE feature catalog and the adapter registry SHALL stay true (rules R44 and R46 pass).

### Out of scope

- Images, files and audio (`llm-media`).
- Streaming replies.
- A reply format for any app.
- A spend cap.

### Risks

- A tool-calling format differs by provider. The adapters hide that, and the contract suite proves it with saved responses.
- Adding an adapter needs one line in the registry (`src/config/registry.ts`). That is a guarded file and will be a `modify` entry in the change plan.
- `cargolinq`'s port has no tools and no `completeJson`. Moving it into the skeleton makes `cargolinq` change its imports later. That is not part of this spec.
