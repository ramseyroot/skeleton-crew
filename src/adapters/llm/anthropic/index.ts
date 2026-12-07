// The Anthropic adapter (llm-text and llm-media designs, adapters): plain `fetch` against the Claude Messages API, no
// SDK, so it runs on Cloudflare Workers. There is no retry. The model name and the key come from config, never from
// code. Errors carry the HTTP status only. Provider text, the prompt, the reply, tool inputs and results, media and
// the key are never put in an error or a log entry. It takes text, images and PDF files, chat turns and tool results.
// It makes no images: `generateImage` returns `forbidden`.

import { portError } from "../../../lib/port-error.ts";
import { err, ok } from "../../../lib/result.ts";
import type { Result } from "../../../lib/result.ts";
import { LlmInputSchema } from "../../../ports/llm.ts";
import type { Llm, LlmJsonReply, LlmReply, LlmUsage, PartKind } from "../../../ports/llm.ts";
import type { Logger } from "../../../ports/logger.ts";
import { checkAccepts, ensureCallIds, fetchWithTimeout, inputError, invalidOutput, keepOfferedCalls, logCall, mediaLog, normalizeInput, toJsonSchema, usageOf } from "../shared.ts";
import { errorMap, kindForStatus } from "./errors.ts";
import { REPLY_TOOL, buildBody, readReply } from "./map.ts";
import type { z } from "zod";

export const ANTHROPIC_VERSION = "2023-06-01";
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";
const NAME = "anthropic";
const STEP = "llm/anthropic";
const ACCEPTS: readonly PartKind[] = ["text", "image", "file"];

export type AnthropicConfig = {
  apiKey: string;
  model: string;
  /** Defaults to the platform fetch. Tests pass saved responses. */
  fetch?: typeof fetch;
  baseUrl?: string;
  logger?: Logger;
};

/** Fails at creation when the model name or the key is missing, not at the first call. */
export function createAnthropicLlm(config: AnthropicConfig): Result<Llm> {
  if (config.apiKey.trim() === "") return err(portError("validation", STEP, "the API key is missing"));
  if (config.model.trim() === "") return err(portError("validation", STEP, "the model name is missing"));
  const doFetch = config.fetch ?? globalThis.fetch;
  const url = `${config.baseUrl ?? ANTHROPIC_BASE_URL}/v1/messages`;

  async function call(rawInput: unknown, schema?: z.ZodType) {
    const parsed = LlmInputSchema.safeParse(rawInput);
    if (!parsed.success) return err(inputError(NAME, parsed.error));
    const input = normalizeInput(parsed.data);
    const refused = checkAccepts(NAME, ACCEPTS, input.messages);
    if (refused) return err(refused);
    if (schema) {
      if (input.tools && input.tools.length > 0) return err(portError("validation", STEP, "completeJson does not take tools"));
      if (toJsonSchema(schema).type !== "object") return err(portError("validation", STEP, "completeJson needs a schema whose root is an object"));
    }
    const sent = await fetchWithTimeout(
      NAME,
      doFetch,
      url,
      {
        method: "POST",
        headers: { "x-api-key": config.apiKey, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" },
        body: JSON.stringify(buildBody(config.model, input, schema)),
      },
      input.timeoutMs,
    );
    if (!sent.ok) return sent;
    const response = sent.value;
    if (!response.ok) {
      const { kind, retryable } = kindForStatus(response.status);
      return err(portError(kind, STEP, `the model provider answered ${response.status}`, { retryable }));
    }
    try {
      return ok({ read: readReply(await response.json()), tools: input.tools, log: mediaLog(input.messages) });
    } catch (thrown) {
      if (thrown instanceof SyntaxError) return err(portError("upstream", STEP, "the model provider answered with a body that is not JSON"));
      return err(portError(errorMap.map(thrown), STEP, "the model provider answer could not be read", { cause: thrown }));
    }
  }

  async function logged<T>(run: () => Promise<Result<{ value: T; log?: Record<string, number> | undefined }>>, usageOfValue: (v: T) => LlmUsage, modelOfValue: (v: T) => string): Promise<Result<T>> {
    const started = performance.now();
    const result = await run();
    logCall(config.logger, NAME, result.ok ? modelOfValue(result.value.value) : config.model, result.ok ? usageOfValue(result.value.value) : null, performance.now() - started, result.ok ? "ok" : result.error.kind, result.ok ? result.value.log : undefined);
    return result.ok ? ok(result.value.value) : result;
  }

  return ok({
    name: NAME,
    accepts: ACCEPTS,
    produces: ["text"],

    complete: (input) =>
      logged<LlmReply>(
        async () => {
          const r = await call(input);
          if (!r.ok) return r;
          const { read, tools, log } = r.value;
          if (read.text === "" && read.toolCalls.length === 0) return err(portError("upstream", STEP, "the model provider answered with no text"));
          const kept = keepOfferedCalls(ensureCallIds(read.toolCalls), tools);
          return ok({ value: { text: read.text, toolCalls: kept.calls, model: read.model ?? config.model, usage: usageOf(read.inputTokens, read.outputTokens, kept.dropped) }, log });
        },
        (v) => v.usage,
        (v) => v.model,
      ),

    completeJson: <T>(input: Parameters<Llm["complete"]>[0], schema: z.ZodType<T>) =>
      logged<LlmJsonReply<T>>(
        async () => {
          const r = await call(input, schema);
          if (!r.ok) return r;
          const { read, log } = r.value;
          const answer = read.toolCalls.find((c) => c.name === REPLY_TOOL);
          const checked = answer ? schema.safeParse(answer.input) : null;
          if (!checked?.success) return err(invalidOutput(NAME));
          return ok({ value: { value: checked.data, model: read.model ?? config.model, usage: usageOf(read.inputTokens, read.outputTokens) }, log });
        },
        (v) => v.usage,
        (v) => v.model,
      ),

    generateImage: async () => err(portError("forbidden", STEP, "this adapter does not make images")),
  });
}
