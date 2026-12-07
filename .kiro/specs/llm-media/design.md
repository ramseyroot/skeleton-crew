---
created: 2026-12-07
updated: 2026-12-07
---

# Design Document: LLM Media, Chat and Actions

## Overview

This design extends the `Llm` port from `llm-text` (merged in PR #2). The input becomes one of `prompt`, `parts` or `messages`. A tool call gets an id and a result can be sent back. A new operation, `generateImage`, returns images. Each app turns abilities on or off in its profile, and a wrapper enforces that. Requirements: `requirements.md` in this folder.

The port keeps no history and runs no tool. The app stores messages and runs tools through `runToolCall` or the new `runToolLoop`.

### Decisions

All values were approved by the user on 2026-12-07 (`confirmed`).

| # | Decision | Value | Status |
|---|---|---|---|
| 1 | Input forms | Exactly one of `prompt`, `parts`, `messages`. One helper turns all three into a message list, and adapters build requests from that list | confirmed |
| 2 | Message types | `user` (parts), `assistant` (text parts and optional `toolCalls`), `tool` (a list of results) | confirmed |
| 3 | Tool call shape | `{ id, name, input }`. Gemini gives no id, so the adapter makes `call_1`, `call_2`, and so on | confirmed |
| 4 | Tool result shape | `{ callId, name, result, isError? }` | confirmed |
| 5 | Old calls | A `prompt` call sends the same request body as today. A message with one text part stays a plain string where the provider allows it | confirmed |
| 6 | Port helpers | `assistantMessage(reply)` and `toolResult(call, result)`. A failed result carries only "The action failed." and `isError: true` | confirmed |
| 7 | Total media per call | 20 MB | confirmed |
| 8 | Messages per call | At most 50 | confirmed |
| 9 | One tool result | At most 50 KB as JSON text | confirmed |
| 10 | Tool loop rounds | At most 5 | confirmed |
| 11 | Image out | 1 to 4 images, each at most 10 MB | confirmed |
| 12 | Anthropic chat | Results go back as `tool_result` blocks in a `user` message | confirmed |
| 13 | OpenAI chat | One `tool` message per result, with `tool_call_id` | confirmed |
| 14 | Gemini chat | `assistant` becomes `model`. Results go back as `functionResponse`, matched by name | confirmed |
| 15 | Image sizes | `square`, `portrait`, `landscape`. OpenAI: 1024x1024, 1024x1536, 1536x1024. Gemini: aspect ratios 1:1, 2:3, 3:2 | confirmed |
| 16 | Image providers | `openai` up to 4 per call. `gemini` 1 per call (a larger count is a `validation` error). `anthropic` none (`forbidden`). `canned` a small fixed PNG | confirmed |
| 17 | Image model setting | `LLM_IMAGE_MODEL`, needed only when `mediaOut` is on | confirmed |
| 18 | Capability lists | `Llm` gets `accepts` (part kinds in) and `produces` (`text`, `image`) | confirmed |
| 19 | Where abilities live | A new `llm` section in the profile: `{ abilities: [...] }`. Default `["text", "json"]` | confirmed |
| 20 | Enforcement | A wrapper `limitAbilities(llm, abilities)` in `src/adapters/llm/abilities.ts`. The registry wraps every adapter. An ability that is off gives `forbidden` before any network call | confirmed |
| 21 | Which call needs which | `messages` needs `chat`. `tools` needs `tools`. Media parts need `mediaIn`. `completeJson` needs `json`. `generateImage` needs `mediaOut` | confirmed |
| 22 | Startup check | A profile is refused if `mediaOut` is on and the adapter makes no images, or the image model is missing | confirmed |
| 23 | Planning docs | `docs/app-parts-checklist.md` item 55 and the coverage template list the six abilities | confirmed |
| 24 | Tool loop helper | `runToolLoop` in `src/lib/tool-loop.ts`: ask, run each call through `runToolCall`, send results, repeat, at most 5 rounds | confirmed |
| 25 | Confirmation in the loop | A call that needs confirmation stops the loop and returns the pending calls and the messages so far. The app asks the person and calls the loop again with the confirmed ids | confirmed |
| 26 | Where messages live | Not in the skeleton. The loop returns the new messages and the app stores them | confirmed |

## Parts

### Port (`src/ports/llm.ts`, modified)

```ts
export const MAX_MEDIA_PARTS = 5;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_MEDIA_BYTES = 20 * 1024 * 1024;
export const MAX_MESSAGES = 50;
export const MAX_TOOL_RESULT_BYTES = 50 * 1024;
export const MAX_IMAGES_OUT = 4;
export const MAX_IMAGE_OUT_BYTES = 10 * 1024 * 1024;

export type TextPart = { kind: "text"; text: string };
export type ImagePart = { kind: "image"; mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif"; data: Uint8Array };
export type FilePart = { kind: "file"; mimeType: "application/pdf"; data: Uint8Array; name?: string };
export type Part = TextPart | ImagePart | FilePart;
export type PartKind = Part["kind"];

export type ToolCall = { id: string; name: string; input: unknown };
export type ToolResult = { callId: string; name: string; result: unknown; isError?: boolean };

export type Message =
  | { role: "user"; parts: Part[] }
  | { role: "assistant"; parts: TextPart[]; toolCalls?: ToolCall[] }
  | { role: "tool"; results: ToolResult[] };

export type ImageSize = "square" | "portrait" | "landscape";
export type Ability = "text" | "json" | "tools" | "chat" | "mediaIn" | "mediaOut";

export type LlmImageInput = { prompt: string; count?: number; size?: ImageSize; timeoutMs?: number };
export type LlmImageReply = { images: { mimeType: "image/png" | "image/jpeg" | "image/webp"; data: Uint8Array }[]; model: string; usage: LlmUsage };

export interface Llm {
  readonly name: string;
  readonly accepts: readonly PartKind[];
  readonly produces: readonly ("text" | "image")[];
  complete(input: LlmInput): Promise<Result<LlmReply>>;
  completeJson<T>(input: LlmInput, schema: z.ZodType<T>): Promise<Result<LlmJsonReply<T>>>;
  generateImage(input: LlmImageInput): Promise<Result<LlmImageReply>>;
}
```

`LlmInputSchema` takes `prompt?`, `parts?` and `messages?`, and a `superRefine` checks, in order: exactly one form, media count and sizes, total bytes, message order, tool call and result pairing, result size. Each failure is a custom issue with a fixed text, such as "image is over 5 MB". The text never holds a value from the input.

Message order rules: the first message is `user`. The last is `user` or `tool`. A `tool` message follows only an `assistant` message with tool calls, and has one result for each call id. An `assistant` message with tool calls is followed by a `tool` message, unless it is the last.

Helpers in the port file:

- `assistantMessage(reply)`: `{ role: "assistant", parts: text part if text is not empty, toolCalls: reply.toolCalls }`.
- `toolResult(call, result)`: from a `Result`. A success gives `{ callId, name, result: value }`. A failure gives `{ callId, name, result: "The action failed.", isError: true }`.

`defineTool` is unchanged.

### Shared code (`src/adapters/llm/shared.ts`, modified)

- `normalizeInput(data)`: returns `{ system, messages, maxOutputTokens, timeoutMs, tools }`. A `prompt` becomes one `user` message with one text part. `parts` becomes one `user` message.
- `inputError(adapter, zodError)`: builds the `validation` error. It keeps only the messages of custom issues. Anything else is "the input is not valid".
- `checkAccepts(accepts, messages)`: a `validation` error for a part kind the adapter does not take.
- `toBase64(bytes)`: chunks of 32768 bytes through `String.fromCharCode` and `btoa`. It works on Workers and Node.
- `mediaStats(messages)`: `{ parts, bytes }` for the log entry.
- `ensureCallIds(calls)`: gives `call_<n>` to any call with no id, and makes ids unique.
- `logCall` gains optional `media` and `images` arguments. It adds `parts` and `mediaBytes`, or `images` and `imageBytes`, to `data` only when they are present. A call without media logs as today.
- `keepOfferedCalls` keeps the `id` on each call.

### Abilities wrapper (`src/adapters/llm/abilities.ts`, new)

`limitAbilities(llm, abilities)` returns an `Llm` with the same `name`, `accepts` and `produces`. Before it calls the inner adapter it checks the input: `messages` needs `chat`, `tools` needs `tools`, any media part needs `mediaIn`, `completeJson` needs `json`, `generateImage` needs `mediaOut`, and any call needs `text` or `json`. A missing ability returns `forbidden`, not retryable, with a message naming the ability. Nothing is sent. It reads the input shape only and never touches part data.

### Adapters

Each real adapter builds its request from the message list. For a `prompt` call the body stays as it is today.

| Adapter | Media in | Tool call and result | Image out |
|---|---|---|---|
| `anthropic` | `image` and `document` blocks, base64 `source` | `tool_use` block in the `assistant` turn. Results as `tool_result` blocks in a `user` message, with `is_error` | none. `produces` is `["text"]`. `generateImage` returns `forbidden` |
| `openai` | `image_url` with a data URI. `file` part with `file_data` and the fixed file name `document.pdf` | `tool_calls` with `arguments` as JSON text. One `tool` message per result | `/v1/images/generations` with `n`, `size`, and the image model. Reads `data[].b64_json` |
| `gemini` | `inlineData` with `mimeType` and base64 `data` | `functionCall` in a `model` turn. Results as `functionResponse` parts in a `user` turn, matched by name | `generateContent` with the image model and `responseModalities: ["IMAGE"]`, `imageConfig.aspectRatio`. One image per call |
| `canned` | Accepts all. Rules take `match`, `has: "image" \| "file"` or both | Rules may return tool calls with ids. A `tool` message needs no special rule | A rule may return images. The default is a 1x1 PNG |

Error mapping, retry rules and logging are unchanged. `generateImage` uses the same status table. A reply image over 10 MB, or a reply with no image, is an `upstream` error that is not retryable. The model name for images comes from a new field `imageModel` in each adapter's config.

`canned` token counts: media parts add `ceil(bytes / 4096)` to the input count. `canned` options gain `accepts` and `produces`, so a test can make one that refuses images.

### Tool loop (`src/lib/tool-loop.ts`, new)

```ts
runToolLoop({ llm, input, tools, allowed, confirmedIds, run, where, maxRounds = 5 })
  : Promise<Result<{ reply: LlmReply; newMessages: Message[]; pending: ToolCall[] }>>
```

For each round:
1. Call `llm.complete` with the messages so far.
2. When the reply has no tool calls, return it.
3. Add `assistantMessage(reply)`.
4. For each call: when its tool needs confirmation and its id is not in `confirmedIds`, add it to `pending`.
5. When `pending` is not empty, return now with the reply, the new messages and the pending calls. No call in this round runs.
6. Otherwise run each call through `runToolCall`, add one `tool` message with the results made by `toolResult`, and go on.

After `maxRounds` rounds with calls still coming, it returns a `validation` error "too many tool rounds". The `run` argument takes a call and returns the `Result` of that tool's step, already bound to the strip's principal. The loop imports no step and no adapter.

### Settings, profiles and config

- `Settings` gains `llmImageModel` and `llmAbilities`.
- `profileSchema` gains `llm: { abilities: Ability[] }`. The default is `["text", "json"]`. The three shipped profiles keep the default.
- `compose`: reads `LLM_IMAGE_MODEL`. After the adapter is built, it refuses the profile when `mediaOut` is on and the adapter's `produces` has no `image`, or `LLM_IMAGE_MODEL` is empty, or `mediaIn` is on and `accepts` has no `image` or `file`.
- `registry`: each `llm` entry wraps its adapter with `limitAbilities(adapter, settings.llmAbilities)`. The `canned` entry too.
- `src/test-utils/ports.ts`: the test `llm` is built with all abilities on.

### Docs

`docs/provider-ports.md` Llm section and the built-adapters table, the README, `docs/app-parts-checklist.md` item 55 (the six abilities and what each costs), and `docs/app-coverage.template.md` row 55.

## Files

| File | Action | Guarded |
|---|---|---|
| `src/ports/llm.ts`, `src/ports/llm.test.ts` | modify | yes |
| `src/adapters/llm/shared.ts`, `shared.test.ts` | modify | yes |
| `src/adapters/llm/abilities.ts`, `abilities.test.ts` | new | yes |
| `src/adapters/llm/canned/index.ts`, `canned.test.ts` | modify | yes |
| `src/adapters/llm/anthropic/map.ts`, `index.ts`, `anthropic.test.ts` | modify | yes |
| `src/adapters/llm/openai/map.ts`, `index.ts`, `openai.test.ts` | modify | yes |
| `src/adapters/llm/gemini/map.ts`, `index.ts`, `gemini.test.ts` | modify | yes |
| `src/adapters/llm/<adapter>/<adapter>.media.test.ts` and fixtures | new | yes |
| `src/adapters/llm/contract.test.ts`, `<adapter>/<adapter>.contract.test.ts` | modify | yes |
| `src/lib/tool-call.test.ts` | modify (call shape) | yes |
| `src/lib/tool-loop.ts`, `tool-loop.test.ts` | new | yes |
| `src/config/registry.ts`, `profiles.ts`, `compose.ts` and their tests | modify | no |
| `src/test-utils/ports.ts` | modify | no |
| `tests/lib/step.test.ts`, `strip.test.ts` | modify only if the `Llm` type needs it | no |
| `docs/provider-ports.md`, `README.md`, `docs/app-parts-checklist.md`, `docs/app-coverage.template.md` | modify | no |

## Tests

- Port: each input rule, each limit, message order, tool pairing, the two helpers, a `prompt` call still valid.
- Shared: `normalizeInput` for all three forms, `inputError` holds no value, `toBase64` against known bytes, `ensureCallIds`.
- Abilities: each ability gives `forbidden` when off and passes when on, and nothing reaches the inner adapter when it is off.
- Each real adapter, saved request checks (new `.media.test.ts`): the body for an image, a PDF, a chat with a tool result and an image request. A test also compares the body of a `prompt` call with the body from before this spec.
- Contract suite: image call, PDF call, parts in order, each limit, wrong type, two input forms, a chat with several turns, a tool result, an image generated, and an unsupported kind (on `canned` and in `shared.test.ts`).
- Tool loop: no calls, one round, a pending call that needs confirmation, a confirmed call, the round limit, and a failed call becomes `isError`.
- Config: abilities in profiles, the startup refusals, `LLM_IMAGE_MODEL`.
- Targeted test runs while memory is low. The full check runs once at the end, in parts.

## Risks

- The tool call shape change touches about ten assertions in the `llm-text` tests. Each is updated in the task of the file it sits in.
- Gemini's newest models may need extra "thought" data returned with tool calls. The saved responses cannot prove this. The docs will list it as a known limit.
- Saved responses and request shapes come from public docs, not live calls.
- The registry wrapper hides the real adapter from code that checks `name`. The wrapper keeps `name`, `accepts` and `produces` from the adapter.
- Base64 bodies use memory. The 20 MB total cap bounds the request near 27 MB as base64.
- Image output has no token count on some providers. `usage` reports 0 there, and the strip's spend cap is the guard.
