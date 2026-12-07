// The Gemini adapter (llm-text design, adapters): plain `fetch` against the generateContent API, no SDK, so it runs
// on Cloudflare Workers. There is no retry. The model name and the key come from config, never from code.
// The key is sent in a header, never in the URL. Errors carry the HTTP status only. Provider text, the prompt, the
// reply, tool inputs and the key are never put in an error or a log entry.

import { portError } from "../../../lib/port-error.ts";
import { err, ok } from "../../../lib/result.ts";
import type { Result } from "../../../lib/result.ts";
import { LlmInputSchema } from "../../../ports/llm.ts";
import type { Llm, LlmJsonReply, LlmReply, LlmUsage } from "../../../ports/llm.ts";
import type { Logger } from "../../../ports/logger.ts";
import { fetchWithTimeout, keepOfferedCalls, logCall, parseJsonReply, toJsonSchema, usageOf } from "../shared.ts";
import { errorMap, kindForStatus } from "./errors.ts";
import { buildBody, readReply } from "./map.ts";
import type { z } from "zod";

export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
const NAME = "gemini";
const STEP = "llm/gemini";
/** The model name goes into the URL path, so only plain characters are allowed. */
const MODEL_NAME = /^[A-Za-z0-9._-]+$/;

export type GeminiConfig = {
  apiKey: string;
  model: string;
  /** Defaults to the platform fetch. Tests pass saved responses. */
  fetch?: typeof fetch;
  baseUrl?: string;
  logger?: Logger;
};

/** Fails at creation when the model name or the key is missing or the model name is not plain, not at the first call. */
export function createGeminiLlm(config: GeminiConfig): Result<Llm> {
  if (config.apiKey.trim() === "") return err(portError("validation", STEP, "the API key is missing"));
  if (config.model.trim() === "") return err(portError("validation", STEP, "the model name is missing"));
  if (!MODEL_NAME.test(config.model)) return err(portError("validation", STEP, "the model name may hold only letters, digits, dots, dashes and underscores"));
  const doFetch = config.fetch ?? globalThis.fetch;
  const url = `${config.baseUrl ?? GEMINI_BASE_URL}/v1beta/models/${config.model}:generateContent`;

  async function call(rawInput: unknown, schema?: z.ZodType) {
    const parsed = LlmInputSchema.safeParse(rawInput);
    if (!parsed.success) return err(portError("validation", STEP, "the input is not valid"));
    const input = parsed.data;
    if (schema) {
      if (input.tools && input.tools.length > 0) return err(portError("validation", STEP, "completeJson does not take tools"));
      if (toJsonSchema(schema).type !== "object") return err(portError("validation", STEP, "completeJson needs a schema whose root is an object"));
    }
    const sent = await fetchWithTimeout(
      NAME,
      doFetch,
      url,
      { method: "POST", headers: { "x-goog-api-key": config.apiKey, "content-type": "application/json" }, body: JSON.stringify(buildBody(input, schema)) },
      input.timeoutMs,
    );
    if (!sent.ok) return sent;
    const response = sent.value;
    if (!response.ok) {
      const { kind, retryable } = kindForStatus(response.status);
      return err(portError(kind, STEP, `the model provider answered ${response.status}`, { retryable }));
    }
    try {
      return ok({ read: readReply(await response.json()), tools: input.tools });
    } catch (thrown) {
      if (thrown instanceof SyntaxError) return err(portError("upstream", STEP, "the model provider answered with a body that is not JSON"));
      return err(portError(errorMap.map(thrown), STEP, "the model provider answer could not be read", { cause: thrown }));
    }
  }

  async function logged<T>(run: () => Promise<Result<T>>, usageOfValue: (v: T) => LlmUsage, modelOfValue: (v: T) => string): Promise<Result<T>> {
    const started = performance.now();
    const result = await run();
    logCall(config.logger, NAME, result.ok ? modelOfValue(result.value) : config.model, result.ok ? usageOfValue(result.value) : null, performance.now() - started, result.ok ? "ok" : result.error.kind);
    return result;
  }

  return ok({
    name: NAME,

    complete: (input) =>
      logged<LlmReply>(
        async () => {
          const r = await call(input);
          if (!r.ok) return r;
          const { read, tools } = r.value;
          if (read.text === "" && read.toolCalls.length === 0) return err(portError("upstream", STEP, read.blocked ? "the model provider blocked the prompt" : "the model provider answered with no text"));
          const kept = keepOfferedCalls(read.toolCalls, tools);
          return ok({ text: read.text, toolCalls: kept.calls, model: read.model ?? config.model, usage: usageOf(read.inputTokens, read.outputTokens, kept.dropped) });
        },
        (v) => v.usage,
        (v) => v.model,
      ),

    completeJson: <T>(input: Parameters<Llm["complete"]>[0], schema: z.ZodType<T>) =>
      logged<LlmJsonReply<T>>(
        async () => {
          const r = await call(input, schema);
          if (!r.ok) return r;
          const { read } = r.value;
          const value = parseJsonReply<T>(NAME, read.text, schema);
          if (!value.ok) return value;
          return ok({ value: value.value, model: read.model ?? config.model, usage: usageOf(read.inputTokens, read.outputTokens) });
        },
        (v) => v.usage,
        (v) => v.model,
      ),
  });
}
