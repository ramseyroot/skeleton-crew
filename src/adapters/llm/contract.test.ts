// Contract suite for the Llm port (llm-text requirement 8.1). Every adapter's test calls `runLlmContract` with a
// harness that makes an Llm which will answer the named scenario: canned from a rule, the real adapters from saved
// provider responses. The same cases then run against all four adapters, so a new provider is proven the same way.

import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { defineTool } from "../../ports/llm.ts";
import type { Llm } from "../../ports/llm.ts";

export type FailKind = "unauthorized" | "rate_limited" | "upstream" | "validation" | "network";

/**
 * What the next call must produce.
 * - `text`: the text "Hello from the model."
 * - `tool-calls`: a call to `look_up` with `{ q: "rice" }` and a call to `delete_all` with `{}`
 * - `json`: the value `{ blocks: [{ kind: "text", text: "Hi" }] }`
 * - `json-wrong`: JSON that does not match that shape
 * - `fail`: a provider failure of the given kind
 */
export type Scenario = { type: "text" } | { type: "tool-calls" } | { type: "json" } | { type: "json-wrong" } | { type: "fail"; kind: FailKind };

export type MakeLlm = (scenario: Scenario) => Llm;

const base = { maxOutputTokens: 100 };
const Reply = z.object({ blocks: z.array(z.object({ kind: z.string(), text: z.string() })) });
const lookUp = defineTool({ name: "look_up", description: "Looks something up.", inputSchema: z.object({ q: z.string() }), readOnly: true });

const RETRYABLE: Record<FailKind, boolean> = { unauthorized: false, rate_limited: true, upstream: true, validation: false, network: true };

export function runLlmContract(name: string, make: MakeLlm): void {
  test(`${name}: has the adapter name`, () => {
    assert.equal(make({ type: "text" }).name, name);
  });

  test(`${name}: complete returns text, a model name and token counts`, async () => {
    const r = await make({ type: "text" }).complete({ ...base, prompt: "Hi" });
    assert.equal(r.ok && r.value.text, "Hello from the model.");
    assert.ok(r.ok && r.value.model !== "");
    assert.ok(r.ok && Number.isInteger(r.value.usage.inputTokens) && Number.isInteger(r.value.usage.outputTokens));
    assert.deepEqual(r.ok && r.value.toolCalls, []);
    assert.equal(r.ok && r.value.usage.droppedToolCalls, 0);
  });

  test(`${name}: a bad input is a validation error`, async () => {
    const llm = make({ type: "text" });
    for (const input of [{ prompt: "", maxOutputTokens: 10 }, { prompt: "x", maxOutputTokens: 0 }, { prompt: "x", maxOutputTokens: 10, timeoutMs: -5 }]) {
      const r = await llm.complete(input);
      assert.equal(!r.ok && r.error.kind, "validation");
    }
  });

  test(`${name}: tool calls are data, and a call for a tool that was not offered is dropped and counted`, async () => {
    const r = await make({ type: "tool-calls" }).complete({ ...base, prompt: "find rice", tools: [lookUp] });
    assert.deepEqual(r.ok && r.value.toolCalls, [{ name: "look_up", input: { q: "rice" } }]);
    assert.ok(r.ok && r.value.usage.droppedToolCalls >= 1);
  });

  test(`${name}: completeJson returns a value that passed the schema`, async () => {
    const r = await make({ type: "json" }).completeJson({ ...base, prompt: "Hi" }, Reply);
    assert.deepEqual(r.ok && r.value.value, { blocks: [{ kind: "text", text: "Hi" }] });
    assert.ok(r.ok && r.value.model !== "");
  });

  test(`${name}: JSON that fails the schema, or text that is not JSON, is invalid_output and not retryable`, async () => {
    for (const scenario of [{ type: "json-wrong" }, { type: "text" }] as const) {
      const r = await make(scenario).completeJson({ ...base, prompt: "Hi" }, Reply);
      assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], ["upstream", false], scenario.type);
      assert.match(!r.ok ? r.error.message : "", /^invalid_output:/);
      assert.doesNotMatch(!r.ok ? r.error.message : "", /unexpected|Hello from the model/);
    }
  });

  test(`${name}: completeJson does not take tools`, async () => {
    const r = await make({ type: "json" }).completeJson({ ...base, prompt: "Hi", tools: [lookUp] }, Reply);
    assert.equal(!r.ok && r.error.kind, "validation");
  });

  for (const kind of Object.keys(RETRYABLE) as FailKind[]) {
    test(`${name}: a ${kind} failure keeps its kind, its retry flag, and shows no provider text`, async () => {
      for (const run of [(l: Llm) => l.complete({ ...base, prompt: "Hi" }), (l: Llm) => l.completeJson({ ...base, prompt: "Hi" }, Reply)]) {
        const r = await run(make({ type: "fail", kind }));
        assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], [kind, RETRYABLE[kind]]);
        assert.doesNotMatch(!r.ok ? r.error.message : "", /SECRET/);
      }
    });
  }
}
