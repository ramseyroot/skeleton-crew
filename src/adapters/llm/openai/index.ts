// The OpenAI adapter (llm-text and llm-media designs, adapters): plain `fetch` against the Chat Completions and Images
// APIs, no SDK, so it runs on Cloudflare Workers. There is no retry. The model names and the key come from config,
// never from code. Errors carry the HTTP status only. Provider text, the prompt, the reply, tool inputs and results,
// media and the key are never put in an error or a log entry. It takes text, images and PDF files, chat turns and tool
// results, and it makes images when an image model is configured.

import { portError } from "../../../lib/port-error.ts";
import { err, ok } from "../../../lib/result.ts";
import type { Result } from "../../../lib/result.ts";
import { LlmImageInputSchema, LlmInputSchema, MAX_IMAGE_OUT_BYTES } from "../../../ports/llm.ts";
import type { Llm, LlmImageReply, LlmJsonReply, LlmReply, LlmUsage, PartKind } from "../../../ports/llm.ts";
import type { Logger } from "../../../ports/logger.ts";
import { checkAccepts, ensureCallIds, fetchWithTimeout, inputError, keepOfferedCalls, logCall, mediaLog, normalizeInput, parseJsonReply, toJsonSchema, usageOf } from "../shared.ts";
import { errorMap, kindForStatus } from "./errors.ts";
import { buildBody, buildImageBody, readImages, readReply } from "./map.ts";
import type { z } from "zod";

export const OPENAI_BASE_URL = "https://api.openai.com";
const NAME = "openai";
const STEP = "llm/openai";
const ACCEPTS: readonly PartKind[] = ["text", "image", "file"];

export type OpenAiConfig = {
  apiKey: string;
  model: string;
  /** The model that makes images. Without it the adapter makes none and `generateImage` returns `forbidden`. */
  imageModel?: string;
  /** Defaults to the platform fetch. Tests pass saved responses. */
  fetch?: typeof fetch;
  baseUrl?: string;
  logger?: Logger;
};

type Logged<T> = { value: T; log?: Record<string, number> | undefined };

/** Fails at creation when the model name or the key is missing, not at the first call. */
export function createOpenAiLlm(config: OpenAiConfig): Result<Llm> {
  if (config.apiKey.trim() === "") return err(portError("validation", STEP, "the API key is missing"));
  if (config.model.trim() === "") return err(portError("validation", STEP, "the model name is missing"));
  const doFetch = config.fetch ?? globalThis.fetch;
  const base = config.baseUrl ?? OPENAI_BASE_URL;
  const headers = { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json" };
  const imageModel = config.imageModel?.trim() ?? "";

  /** Sends one request and returns the parsed JSON body, or an error. Provider text is never read. */
  async function send(path: string, body: unknown, timeoutMs: number): Promise<Result<unknown>> {
    const sent = await fetchWithTimeout(NAME, doFetch, `${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) }, timeoutMs);
    if (!sent.ok) return sent;
    const response = sent.value;
    if (!response.ok) {
      const { kind, retryable } = kindForStatus(response.status);
      return err(portError(kind, STEP, `the model provider answered ${response.status}`, { retryable }));
    }
    try {
      return ok(await response.json());
    } catch (thrown) {
      if (thrown instanceof SyntaxError) return err(portError("upstream", STEP, "the model provider answered with a body that is not JSON"));
      return err(portError(errorMap.map(thrown), STEP, "the model provider answer could not be read", { cause: thrown }));
    }
  }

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
    const body = await send("/v1/chat/completions", buildBody(config.model, input, schema), input.timeoutMs);
    if (!body.ok) return body;
    return ok({ read: readReply(body.value), tools: input.tools, log: mediaLog(input.messages) });
  }

  async function logged<T>(run: () => Promise<Result<Logged<T>>>, usageOfValue: (v: T) => LlmUsage, modelOfValue: (v: T) => string): Promise<Result<T>> {
    const started = performance.now();
    const result = await run();
    logCall(config.logger, NAME, result.ok ? modelOfValue(result.value.value) : config.model, result.ok ? usageOfValue(result.value.value) : null, performance.now() - started, result.ok ? "ok" : result.error.kind, result.ok ? result.value.log : undefined);
    return result.ok ? ok(result.value.value) : result;
  }

  return ok({
    name: NAME,
    accepts: ACCEPTS,
    produces: imageModel === "" ? ["text"] : ["text", "image"],

    complete: (input) =>
      logged<LlmReply>(
        async () => {
          const r = await call(input);
          if (!r.ok) return r;
          const { read, tools, log } = r.value;
          if (read.text === "" && read.toolCalls.length === 0) return err(portError("upstream", STEP, read.refused ? "the model provider refused to answer" : "the model provider answered with no text"));
          const kept = keepOfferedCalls(ensureCallIds(read.toolCalls), tools);
          return ok({ value: { text: read.text, toolCalls: kept.calls, model: read.model ?? config.model, usage: usageOf(read.inputTokens, read.outputTokens, kept.dropped + read.unreadableCalls) }, log });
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
          const value = parseJsonReply<T>(NAME, read.text, schema);
          if (!value.ok) return value;
          return ok({ value: { value: value.value, model: read.model ?? config.model, usage: usageOf(read.inputTokens, read.outputTokens) }, log });
        },
        (v) => v.usage,
        (v) => v.model,
      ),

    generateImage: (input) =>
      logged<LlmImageReply>(
        async () => {
          if (imageModel === "") return err(portError("forbidden", STEP, "this adapter has no image model, so it makes no images"));
          const parsed = LlmImageInputSchema.safeParse(input);
          if (!parsed.success) return err(inputError(NAME, parsed.error));
          const body = await send("/v1/images/generations", buildImageBody(imageModel, parsed.data), parsed.data.timeoutMs);
          if (!body.ok) return body;
          const read = readImages(body.value);
          if (read.images.length === 0 || read.unreadable > 0) return err(portError("upstream", STEP, "the model provider answered with no image that could be read"));
          if (read.images.some((i) => i.data.length > MAX_IMAGE_OUT_BYTES)) return err(portError("upstream", STEP, "the model provider returned an image over the size limit"));
          const bytes = read.images.reduce((sum, i) => sum + i.data.length, 0);
          return ok({ value: { images: read.images, model: imageModel, usage: usageOf(read.inputTokens, read.outputTokens) }, log: { images: read.images.length, imageBytes: bytes } });
        },
        (v) => v.usage,
        (v) => v.model,
      ),
  });
}
