// Contract suite for the Llm port (llm-text requirement 8.1, llm-media requirement 7.1). Every adapter's contract test
// calls `runLlmContract` with a harness that makes an Llm which will answer the named scenario: canned from a rule, the
// real adapters from saved provider responses. The same cases then run against all four adapters, so a new provider
// is proven the same way.

import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { MAX_FILE_BYTES, MAX_IMAGE_BYTES, defineTool } from "../../ports/llm.ts";
import type { Llm, Message } from "../../ports/llm.ts";
import { limitAbilities } from "./abilities.ts";

export type FailKind = "unauthorized" | "rate_limited" | "upstream" | "validation" | "network";

/**
 * What the next call must produce.
 * - `text`: the text "Hello from the model."
 * - `tool-calls`: a call to `look_up` with `{ q: "rice" }` and a call to `delete_all` with `{}`
 * - `json`: the value `{ blocks: [{ kind: "text", text: "Hi" }] }`
 * - `json-wrong`: JSON that does not match that shape
 * - `image`: at least one image. An adapter that makes no images is given the `text` answer
 * - `fail`: a provider failure of the given kind
 */
export type Scenario = { type: "text" } | { type: "tool-calls" } | { type: "json" } | { type: "json-wrong" } | { type: "image" } | { type: "fail"; kind: FailKind };

export type MakeLlm = (scenario: Scenario) => Llm;

const base = { maxOutputTokens: 100 };
const Reply = z.object({ blocks: z.array(z.object({ kind: z.string(), text: z.string() })) });
const lookUp = defineTool({ name: "look_up", description: "Looks something up.", inputSchema: z.object({ q: z.string() }), readOnly: true });

const RETRYABLE: Record<FailKind, boolean> = { unauthorized: false, rate_limited: true, upstream: true, validation: false, network: true };

const text = { kind: "text", text: "What is this?" } as const;
const image = { kind: "image", mimeType: "image/png", data: new Uint8Array([1, 2, 3]) } as const;
const pdf = { kind: "file", mimeType: "application/pdf", data: new Uint8Array([4, 5, 6]), name: "SECRET-NAME.pdf" } as const;
const userText = (t: string): Message => ({ role: "user", parts: [{ kind: "text", text: t }] });

export function runLlmContract(name: string, make: MakeLlm): void {
  test(`${name}: has the adapter name, accepts text and says what it produces`, () => {
    const llm = make({ type: "text" });
    assert.equal(llm.name, name);
    assert.ok(llm.accepts.includes("text"));
    assert.ok(llm.produces.includes("text"));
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

  test(`${name}: tool calls have ids and are data, and a call for a tool that was not offered is dropped and counted`, async () => {
    const r = await make({ type: "tool-calls" }).complete({ ...base, prompt: "find rice", tools: [lookUp] });
    assert.equal(r.ok && r.value.toolCalls.length, 1);
    const call = r.ok ? r.value.toolCalls[0] : undefined;
    assert.deepEqual([call?.name, call?.input], ["look_up", { q: "rice" }]);
    assert.ok(typeof call?.id === "string" && call.id !== "");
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

  test(`${name}: an image call, a PDF call and a mix of text, image and PDF in order are answered`, async () => {
    const probe = make({ type: "text" });
    assert.ok(probe.accepts.includes("image") && probe.accepts.includes("file"));
    for (const parts of [[text, image], [text, pdf], [text, image, pdf, image]]) {
      // A real adapter's harness answers one call, so each call gets its own adapter.
      const r = await make({ type: "text" }).complete({ ...base, parts: [...parts] });
      assert.equal(r.ok && r.value.text, "Hello from the model.");
    }
  });

  test(`${name}: completeJson works with parts and with messages`, async () => {
    const a = await make({ type: "json" }).completeJson({ ...base, parts: [text, image] }, Reply);
    assert.equal(a.ok, true);
    const b = await make({ type: "json" }).completeJson({ ...base, messages: [userText("Hi")] }, Reply);
    assert.equal(b.ok, true);
  });

  test(`${name}: media limits and types are refused as validation errors, naming the rule and holding no value`, async () => {
    const llm = make({ type: "text" });
    const cases: Array<[unknown, string]> = [
      [{ parts: Array.from({ length: 6 }, () => image) }, "more than 5 media parts"],
      [{ parts: [{ ...image, data: new Uint8Array(MAX_IMAGE_BYTES + 1) }] }, "image is over 5 MB"],
      [{ parts: [{ ...pdf, data: new Uint8Array(MAX_FILE_BYTES + 1) }] }, "PDF is over 10 MB"],
      [{ parts: [{ ...image, mimeType: "image/bmp" }] }, "image type is not allowed"],
      [{ parts: [{ ...pdf, mimeType: "text/plain" }] }, "file type is not allowed"],
      [{ parts: [{ ...image, data: new Uint8Array(0) }] }, "a media part has no bytes"],
      [{ prompt: "Hi", parts: [text] }, "give exactly one of prompt, parts or messages"],
      [{ prompt: "Hi", messages: [userText("Hi")] }, "give exactly one of prompt, parts or messages"],
    ];
    for (const [extra, rule] of cases) {
      const r = await llm.complete({ ...base, ...(extra as object) } as never);
      assert.equal(!r.ok && r.error.kind, "validation", rule);
      assert.match(!r.ok ? r.error.message : "", new RegExp(rule));
      assert.doesNotMatch(!r.ok ? r.error.message : "", /SECRET-NAME/);
    }
  });

  test(`${name}: a chat with several turns is answered`, async () => {
    const r = await make({ type: "text" }).complete({
      ...base,
      messages: [userText("Hi"), { role: "assistant", parts: [{ kind: "text", text: "Hello." }] }, userText("And now?")],
    });
    assert.equal(r.ok && r.value.text, "Hello from the model.");
  });

  test(`${name}: a tool result can be sent back, and a tool call without its result is refused`, async () => {
    const call = { id: "c1", name: "look_up", input: { q: "rice" } };
    const asked = [userText("find rice"), { role: "assistant", parts: [], toolCalls: [call] }] as const;
    const withResult = await make({ type: "text" }).complete({
      ...base,
      tools: [lookUp],
      messages: [...asked, { role: "tool", results: [{ callId: "c1", name: "look_up", result: { found: 3 } }] }] as never,
    });
    assert.equal(withResult.ok && withResult.value.text, "Hello from the model.");
    const withoutResult = await make({ type: "text" }).complete({ ...base, tools: [lookUp], messages: [...asked] as never });
    assert.equal(!withoutResult.ok && withoutResult.error.kind, "validation");
  });

  test(`${name}: generateImage returns images, or is forbidden when the adapter makes none`, async () => {
    const llm = make({ type: "image" });
    const r = await llm.generateImage({ prompt: "a cat" });
    if (llm.produces.includes("image")) {
      assert.ok(r.ok && r.value.images.length >= 1);
      assert.ok(r.ok && r.value.images.every((i) => i.mimeType.startsWith("image/") && i.data.length > 0));
      assert.ok(r.ok && r.value.model !== "");
    } else {
      assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], ["forbidden", false]);
    }
  });

  test(`${name}: generateImage refuses a bad count or size as a validation error, or is forbidden when the adapter makes none`, async () => {
    const llm = make({ type: "image" });
    const want = llm.produces.includes("image") ? "validation" : "forbidden";
    for (const input of [{ prompt: "a cat", count: 9 }, { prompt: "a cat", count: 0 }, { prompt: "a cat", size: "huge" as never }, { prompt: "" }]) {
      const r = await llm.generateImage(input);
      assert.equal(!r.ok && r.error.kind, want);
    }
  });

  test(`${name}: an ability that is off is forbidden before any call`, async () => {
    const off = limitAbilities(make({ type: "text" }), ["text", "json"]);
    const media = await off.complete({ ...base, parts: [text, image] });
    const chat = await off.complete({ ...base, messages: [userText("Hi")] });
    const tools = await off.complete({ ...base, prompt: "Hi", tools: [lookUp] });
    const img = await off.generateImage({ prompt: "a cat" });
    assert.deepEqual([media, chat, tools, img].map((r) => !r.ok && r.error.kind), ["forbidden", "forbidden", "forbidden", "forbidden"]);
    assert.equal(off.name, name);
    const plain = await off.complete({ ...base, prompt: "Hi" });
    assert.equal(plain.ok, true);
  });

  for (const kind of Object.keys(RETRYABLE) as FailKind[]) {
    test(`${name}: a ${kind} failure keeps its kind, its retry flag, and shows no provider text`, async () => {
      const runs = [(l: Llm) => l.complete({ ...base, prompt: "Hi" }), (l: Llm) => l.completeJson({ ...base, prompt: "Hi" }, Reply)];
      if (make({ type: "text" }).produces.includes("image")) runs.push((l: Llm) => l.generateImage({ prompt: "a cat" }) as never);
      for (const run of runs) {
        const r = await run(make({ type: "fail", kind }));
        assert.deepEqual(!r.ok && [r.error.kind, r.error.retryable], [kind, RETRYABLE[kind]]);
        assert.doesNotMatch(!r.ok ? r.error.message : "", /SECRET/);
      }
    });
  }
}
