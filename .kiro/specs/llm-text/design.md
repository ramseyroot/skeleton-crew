---
created: 2026-12-07
updated: 2026-12-07
---

# Design Document: LLM Text

## Overview

One `Llm` port in `src/ports/llm.ts`, four adapters in `src/adapters/llm/<name>/`, one function `runToolCall` in `src/lib/tool-call.ts`, and the wiring in the adapter registry, the profiles and the compose checks. Requirements: `requirements.md` in this folder.

The port turns a prompt into text, checked JSON, or tool calls. It never runs a tool and never acts on a reply. A strip runs a tool call through `runToolCall`, under its own allowed list.

### Decisions

All values were approved by the user on 2026-12-07 (`confirmed`).

| # | Decision | Value | Status |
|---|---|---|---|
| 1 | Error kinds | No new kind. `invalid_output` is kind `upstream`, not retryable, message starting `invalid_output:`. `src/lib/result.ts` is not changed | confirmed |
| 2 | Port file | `src/ports/llm.ts`: input schema, `Tool` type, `Llm` interface, docs | confirmed |
| 3 | Input | `LlmInput`: `system?`, `prompt`, `maxOutputTokens`, `timeoutMs` (default 8000), `tools?`. `completeJson` adds `schema` | confirmed |
| 4 | Tool | `{ name, description, inputSchema, readOnly, confirm }`. `confirm` is `true` unless `readOnly` is `true`. `defineTool` enforces it | confirmed |
| 5 | Tool call | `{ name, input }`. The adapter checks only that the name is in `tools`. `runToolCall` checks the input | confirmed |
| 6 | Schema to JSON Schema | Zod's own `toJSONSchema`. No new package | confirmed |
| 7 | JSON mode | `anthropic`: forced tool whose input is the schema. `openai`: `response_format` with JSON Schema. `gemini`: `responseMimeType` and `responseSchema`. Each adapter checks the result with Zod | confirmed |
| 8 | Adapter files | A folder per adapter: `index.ts` (calls), `map.ts` (request and reply shaping), `errors.ts` (error table) | confirmed |
| 9 | Shared code | `src/adapters/llm/shared.ts`: timeout wrapper, JSON Schema helper, log entry | confirmed |
| 10 | Error table | 401 or 403 `unauthorized`; 429 `rate_limited` (retryable); 5xx `upstream` (retryable); timeout `network` (retryable); 400 `validation`; unreadable reply `upstream`. One test per row | confirmed |
| 11 | `runToolCall` | `src/lib/tool-call.ts`. Takes tools, allowed names, the call, `confirmed`, and `run`. Returns `Result` | confirmed |
| 12 | Where tools run | `run` is a step the strip lists. `runToolCall` imports no step | confirmed |
| 13 | Settings | `llmModel` from `LLM_MODEL`, `llmKey` from `LLM_API_KEY`. Empty when unset | confirmed |
| 14 | Profiles | New `llm` slot: `canned`, `anthropic`, `openai`, `gemini`. `local` and `dev` use `canned`. `prod` may use any | confirmed |
| 15 | Compose checks | A real `llm` adapter needs `LLM_MODEL` and `LLM_API_KEY`, or start fails, as for `PAYSTACK_SECRET_KEY` | confirmed |
| 16 | Registry | Four entries. Hosts: `api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com`. `canned` is offline | confirmed |
| 17 | Contract suite | One file, same cases on all four adapters, with saved responses in `fixtures/` | confirmed |
| 18 | `canned` | Rules map a prompt match to fixed text, JSON or tool call. A rule can fail with a chosen kind | confirmed |
| 19 | Logging | One entry per call: adapter, model, tokens, duration. Built in `shared.ts` | confirmed |
| 20 | Docs | `docs/provider-ports.md` row filled in, plus an example app reply schema | confirmed |

## Parts

### Port (`src/ports/llm.ts`)

```ts
export const LlmInputSchema = z.object({
  system: z.string().min(1).optional(),
  prompt: z.string().min(1),
  maxOutputTokens: z.number().int().positive(),
  timeoutMs: z.number().int().positive().default(DEFAULT_LLM_TIMEOUT_MS),
  tools: z.array(ToolSchema).optional(),
});

export type Tool = { name: string; description: string; inputSchema: z.ZodType; readOnly: boolean; confirm: boolean };
export type ToolCall = { name: string; input: unknown };
export type LlmUsage = { inputTokens: number; outputTokens: number; droppedToolCalls: number };
export type LlmReply = { text: string; toolCalls: ToolCall[]; model: string; usage: LlmUsage };
export type LlmJsonReply<T> = { value: T; model: string; usage: LlmUsage };

export interface Llm {
  readonly name: string; // "canned" | "anthropic" | "openai" | "gemini"
  complete(input: LlmInput): Promise<Result<LlmReply>>;
  completeJson<T>(input: LlmInput, schema: z.ZodType<T>): Promise<Result<LlmJsonReply<T>>>;
}
```

`defineTool` returns a `Tool` and throws at creation when `readOnly` is not `true` and `confirm` is `false`. The port file carries the note that model output is data, never instructions, and one example reply schema with block kinds (`text`, `list`, `card`, `action`) for apps to copy.

### Shared code (`src/adapters/llm/shared.ts`)

- `withTimeout(ms, fetchFn)`: aborts at `timeoutMs`, maps to a retryable `network` error.
- `toJsonSchema(schema, dialect)`: calls Zod's `toJSONSchema`. The `gemini` dialect removes keywords that provider does not accept (the list is fixed in the file and tested).
- `logCall(logger, adapter, model, usage, durationMs)`: the only place that builds the log entry. It takes no prompt, no reply and no tool input, so they cannot get in.
- `invalidOutput(adapter)`: builds the `upstream` error with the `invalid_output:` message prefix. The message holds no reply text.
- `keepOfferedCalls(calls, tools)`: drops calls for unknown names and returns the count for `usage.droppedToolCalls`.

### Adapters

| Adapter | Call | JSON mode | Tool format |
|---|---|---|---|
| `canned` | none | Fixed value from a rule, checked by the schema | Fixed calls from a rule |
| `anthropic` | Messages API | A forced tool named `reply`, input is the schema | `tools` with `input_schema`, `tool_use` blocks |
| `openai` | Chat Completions | `response_format: json_schema` | `tools` of type `function`, `tool_calls` |
| `gemini` | `generateContent` | `responseMimeType` and `responseSchema` | `functionDeclarations`, `functionCall` parts |

Each real adapter takes `{ fetch, model, apiKey, logger, clock }` at creation and returns an error at creation when the model or key is empty. The key is sent in a header and is never put in a URL, a log entry or an error. No adapter retries.

`canned` takes a list of rules `{ match, text?, json?, toolCalls?, fail? }` at creation. The first rule whose `match` is found in the prompt wins. With no rule it returns a fixed default text.

### `runToolCall` (`src/lib/tool-call.ts`)

```ts
runToolCall({ tools, allowed, call, confirmed, run }): Promise<Result<unknown>>
```

In order:
1. The tool is in `tools`, or `validation` error.
2. The tool name is in `allowed`, or `forbidden` error.
3. `call.input` passes the tool's `inputSchema`, or `validation` error.
4. When the tool's `confirm` is `true` and `confirmed` is not `true`, a `forbidden` error. Nothing runs.
5. `run(input)` runs and its `Result` is returned.

`run` is the step the strip lists for that tool, so the step's own budget and permissions apply. `runToolCall` imports no step and no adapter. Errors carry no input values.

### Wiring

- `src/config/registry.ts`: four `llm` entries with their hosts, and `llmModel` and `llmKey` in `Settings`.
- `src/config/profiles.ts`: the `llm` slot, `canned` in `local` and `dev`.
- `src/config/compose.ts`: read `LLM_MODEL` and `LLM_API_KEY`, and add the missing-setting problem for a real adapter.
- Tests of the three files above get new cases.

## Files

| File | Action | Guarded |
|---|---|---|
| `src/ports/llm.ts` | new | yes |
| `src/adapters/llm/shared.ts` and `shared.test.ts` | new | yes |
| `src/adapters/llm/canned/` (`index.ts`, `errors.ts`, tests) | new | yes |
| `src/adapters/llm/anthropic/`, `openai/`, `gemini/` (`index.ts`, `map.ts`, `errors.ts`, tests, `fixtures/`) | new | yes |
| `src/adapters/llm/contract.test.ts` | new | yes |
| `src/lib/tool-call.ts` and `tool-call.test.ts` | new | yes |
| `src/config/registry.ts`, `profiles.ts`, `compose.ts` and their tests | edit | yes, `modify` |
| `docs/provider-ports.md`, `README.md` | edit | no |
| `features.catalog.json` | no change | no |

## Tests

- Contract suite on all four adapters: plain text, JSON passes the schema, JSON fails the schema, one tool call, a tool not offered (dropped and counted), and each error row. Saved responses only.
- `runToolCall`: each of the five checks, and a passing run.
- `defineTool`: refuses a write tool with `confirm: false`.
- `shared.ts`: timeout, Gemini keyword removal, the log entry holds no prompt or reply.
- Compose and profiles: a real adapter without its settings fails at start. `local` and `dev` reject a real adapter.
- Targeted runs while memory is low. The full check runs once at the end, in parts if memory is tight.

## Risks

- Saved responses come from each provider's public docs, not a live call. A live check needs the owner's key.
- Gemini accepts fewer JSON Schema keywords. The helper drops them, so a schema can be looser at the provider than in Zod. The Zod check afterwards still enforces the full schema.
- `usage` gains `droppedToolCalls`. Any later caller of `cargolinq`'s old shape must adapt when it switches.
- Registry, profiles and compose are shared by every port. Their existing tests must pass after each edit.
