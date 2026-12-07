---
created: 2026-12-07
updated: 2026-12-07
---

# Tasks: LLM Media, Chat and Actions

All tasks run one at a time, in order, by the main agent. Each task runs only its own test files with `node --test`. `tsc` is red from task 1 to 6, because the `Llm` type gains members the adapters do not have yet. It is run first after task 7. The full check runs once, in task 12, in parts. Each task ends with one commit named `task(llm-media/<id>): <title>` and a row in `progress.md`. No test run starts while another is running.

- [x] 1. Extend the port
  - Mode: sequential
  - Writes: src/ports/llm.ts, src/ports/llm.test.ts
  - Notes: part, message, tool result and image types; the input schema with `prompt`, `parts` or `messages`, the limits and message order; `accepts`, `produces`, `generateImage`; `ToolCall` gets an `id`; `assistantMessage` and `toolResult`. If the input schema cannot keep a `prompt` call valid, stop and tell the user before task 2. Test: `node --test src/ports/llm.test.ts`. Requirements 1, 2, 3.1, 8, 9.1, 9.2, 9.4, 9.6, 10.1, 10.3.
- [x] 2. Extend the shared code
  - Mode: sequential
  - Writes: src/adapters/llm/shared.ts, src/adapters/llm/shared.test.ts
  - Notes: `normalizeInput`, `inputError`, `checkAccepts`, `toBase64`, `mediaStats`, `ensureCallIds`, log fields for media and images, `keepOfferedCalls` keeps the id. Test: `node --test src/adapters/llm/shared.test.ts`. Requirements 2.4, 2.5, 3.2, 4.6, 6.
- [x] 3. Add the abilities wrapper
  - Mode: sequential
  - Writes: src/adapters/llm/abilities.ts, src/adapters/llm/abilities.test.ts
  - Notes: `limitAbilities(llm, abilities)`. A missing ability gives `forbidden` before any call and never reads part data. Test: `node --test src/adapters/llm/abilities.test.ts`. Requirements 11.1, 11.3.
- [x] 4. Update the canned adapter
  - Mode: sequential
  - Writes: src/adapters/llm/canned/index.ts, src/adapters/llm/canned/canned.test.ts
  - Notes: messages, `has: "image" | "file"` rules, tool call ids, image output with a 1x1 PNG, `accepts` and `produces` options, byte-based token counts. Test: `node --test src/adapters/llm/canned/canned.test.ts`. Requirement 5.
- [x] 5. Update the anthropic adapter
  - Mode: sequential
  - Writes: src/adapters/llm/anthropic/map.ts, src/adapters/llm/anthropic/index.ts, src/adapters/llm/anthropic/anthropic.test.ts, src/adapters/llm/anthropic/anthropic.media.test.ts, src/adapters/llm/anthropic/fixtures/**
  - Notes: `image` and `document` blocks, `tool_result` blocks, `generateImage` returns `forbidden`. A test compares the body of a `prompt` call with the body from before this spec. Test: `node --test src/adapters/llm/anthropic/anthropic.test.ts src/adapters/llm/anthropic/anthropic.media.test.ts`. Requirements 3, 4.1, 4.5, 9.3, 10.2.
- [x] 6. Update the openai adapter and add image output
  - Mode: sequential
  - Writes: src/adapters/llm/openai/map.ts, src/adapters/llm/openai/index.ts, src/adapters/llm/openai/openai.test.ts, src/adapters/llm/openai/openai.media.test.ts, src/adapters/llm/openai/fixtures/**
  - Notes: `image_url` and `file` parts, `tool` messages, `/v1/images/generations` with `imageModel`. Same body check for a `prompt` call. Test: `node --test src/adapters/llm/openai/openai.test.ts src/adapters/llm/openai/openai.media.test.ts`. Requirements 3, 4.2, 4.5, 9.3, 10.
- [x] 7. Update the gemini adapter and add image output
  - Mode: sequential
  - Writes: src/adapters/llm/gemini/map.ts, src/adapters/llm/gemini/index.ts, src/adapters/llm/gemini/gemini.test.ts, src/adapters/llm/gemini/gemini.media.test.ts, src/adapters/llm/gemini/fixtures/**
  - Notes: `inlineData`, `functionResponse` matched by name, ids made by `ensureCallIds`, image output with one image per call. Same body check for a `prompt` call. Test: `node --test src/adapters/llm/gemini/gemini.test.ts src/adapters/llm/gemini/gemini.media.test.ts`. Then run `tsc --noEmit`. It must be green apart from the files of tasks 8 to 10. Requirements 3, 4.3, 4.5, 9.3, 10.
- [x] 8. Update the tool test and add the tool loop
  - Mode: sequential
  - Writes: src/lib/tool-call.test.ts, src/lib/tool-loop.ts, src/lib/tool-loop.test.ts
  - Notes: `runToolLoop` with the round limit and pending confirmation. Test: `node --test src/lib/tool-call.test.ts src/lib/tool-loop.test.ts`. Requirement 9.7.
- [x] 9. Extend the contract suite
  - Mode: sequential
  - Writes: src/adapters/llm/contract.test.ts, src/adapters/llm/canned/canned.contract.test.ts, src/adapters/llm/anthropic/anthropic.contract.test.ts, src/adapters/llm/openai/openai.contract.test.ts, src/adapters/llm/gemini/gemini.contract.test.ts
  - Notes: new scenarios and cases for every new ability, run on all four adapters. Test: `node --test` on the five files. Requirement 7.1.
- [x] 10. Wire abilities and the image model into the config
  - Mode: sequential
  - Writes: src/config/registry.ts, src/config/profiles.ts, src/config/compose.ts, src/config/profiles.test.ts, src/config/compose.test.ts, src/test-utils/ports.ts, tests/lib/step.test.ts, tests/lib/strip.test.ts
  - Notes: the two `tests/lib` files only if the types need it. Test: `node --test src/config/profiles.test.ts src/config/compose.test.ts`. Then `tsc --noEmit` must be fully green, and the conformance rules must pass. Requirements 11.2, 11.5, 11.6.
- [ ] 11. Update the docs
  - Mode: sequential
  - Writes: docs/provider-ports.md, README.md, docs/app-parts-checklist.md, docs/app-coverage.template.md
  - Notes: run the conformance rules after, including R28 and R41 (dates). Requirements 7.3, 7.4, 11.4.
- [ ] 12. Run the full check and finish
  - Mode: sequential
  - Writes: .kiro/specs/llm-media/progress.md
  - Notes: conformance rules, `tsc --noEmit`, and all tests, in parts if memory is tight. Fix any failure. Set the change plan to `done` in its own commit after the user reviews. Requirement 7.5.
