---
created: 2026-12-07
updated: 2026-12-07
---

# Tasks: LLM Text

All tasks run one at a time, in order, by the main agent. Each task runs only its own test file. The full check runs once, in task 10, in parts if memory is tight. Each task ends with one commit named `task(llm-text/<id>): <title>` and a row in `progress.md`.

- [x] 1. Add the port, `defineTool` and the shared code
  - Mode: sequential
  - Writes: src/ports/llm.ts, src/ports/llm.test.ts, src/adapters/llm/shared.ts, src/adapters/llm/shared.test.ts
  - Notes: input schema, `Tool`, `ToolCall`, `Llm`, `defineTool`; `withTimeout`, `toJsonSchema` (with the Gemini dialect), `logCall`, `invalidOutput`, `keepOfferedCalls`. Test: `node --test src/ports/llm.test.ts src/adapters/llm/shared.test.ts`. Requirements 1, 2.3, 3.1, 3.5, 7.2.
- [x] 2. Add the canned adapter
  - Mode: sequential
  - Writes: src/adapters/llm/canned/index.ts, src/adapters/llm/canned/errors.ts, src/adapters/llm/canned/canned.test.ts
  - Notes: rules map a prompt match to text, JSON or tool calls, and can fail with a chosen kind. Test: `node --test src/adapters/llm/canned/canned.test.ts`. Requirements 5.1, 5.2.
- [x] 3. Add the anthropic adapter
  - Mode: sequential
  - Writes: src/adapters/llm/anthropic/index.ts, src/adapters/llm/anthropic/map.ts, src/adapters/llm/anthropic/errors.ts, src/adapters/llm/anthropic/anthropic.test.ts, src/adapters/llm/anthropic/fixtures/**
  - Notes: Messages API, forced `reply` tool for JSON, `tool_use` blocks, error table with one test per row. Saved responses only. Test: `node --test src/adapters/llm/anthropic/anthropic.test.ts`. Requirements 2, 3, 5.3 to 5.7, 6.
- [x] 4. Add the openai adapter
  - Mode: sequential
  - Writes: src/adapters/llm/openai/index.ts, src/adapters/llm/openai/map.ts, src/adapters/llm/openai/errors.ts, src/adapters/llm/openai/openai.test.ts, src/adapters/llm/openai/fixtures/**
  - Notes: Chat Completions, `response_format` JSON Schema, `tool_calls`. Test: `node --test src/adapters/llm/openai/openai.test.ts`. Requirements as task 3.
- [x] 5. Add the gemini adapter
  - Mode: sequential
  - Writes: src/adapters/llm/gemini/index.ts, src/adapters/llm/gemini/map.ts, src/adapters/llm/gemini/errors.ts, src/adapters/llm/gemini/gemini.test.ts, src/adapters/llm/gemini/fixtures/**
  - Notes: `generateContent`, `responseSchema`, `functionCall` parts. The key goes in a header, not the URL. Test: `node --test src/adapters/llm/gemini/gemini.test.ts`. Requirements as task 3.
- [x] 6. Add runToolCall
  - Mode: sequential
  - Writes: src/lib/tool-call.ts, src/lib/tool-call.test.ts
  - Notes: the five checks in order, then `run`. Imports no step and no adapter. Test: `node --test src/lib/tool-call.test.ts`. Requirement 4.
- [x] 7. Wire the port into the config
  - Mode: sequential
  - Writes: src/lib/step.ts, src/config/registry.ts, src/config/profiles.ts, src/config/compose.ts, src/config/profiles.test.ts, src/config/compose.test.ts, src/test-utils/ports.ts
  - Notes: `Ports` and `PortName` get `llm`; four registry entries with hosts; `llmModel` and `llmKey`; the `llm` slot; the missing-setting check. If `src/app/runtime.ts` needs a change, stop, add it to the change plan with the user's review, then edit it. After the task run `node --test src/config/profiles.test.ts src/config/compose.test.ts` and `tsc --noEmit`. Requirements 5.4, 5.5, 5.8.
- [ ] 8. Add the contract suite
  - Mode: sequential
  - Writes: src/adapters/llm/contract.test.ts
  - Notes: the same cases on all four adapters with saved responses. Test: `node --test src/adapters/llm/contract.test.ts`. Requirement 8.1, 8.2.
- [ ] 9. Update the docs and the protected config line
  - Mode: sequential
  - Writes: docs/provider-ports.md, README.md, conformance.config.json
  - Notes: protected file. Stop and ask for the user's unlock (`touch .conformance/unlock`) before starting. Docs get the `Llm` row, the four adapters and an example reply schema. Requirement 8.3, 8.4.
- [ ] 10. Run the full check and finish
  - Mode: sequential
  - Writes: .kiro/specs/llm-text/progress.md
  - Notes: conformance rules, `tsc --noEmit` and all tests, in parts if memory is tight. Fix any failure. Set the change plan to `done` in its own commit after the user reviews. Requirement 8.5.
