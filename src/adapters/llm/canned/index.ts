// Canned Llm adapter (llm-text and llm-media designs, adapters). No network. Rules are tried in order and the first
// match wins, so the same input always gives the same output. An input that no rule matches is a `validation` error,
// so a test never passes by accident. Token counts come from character and byte lengths, so they are stable.
// It supports every ability: parts, messages, tool calls with ids, tool results and image output.

import { portError } from "../../../lib/port-error.ts";
import { err, ok } from "../../../lib/result.ts";
import type { ErrorKind } from "../../../lib/result.ts";
import { LlmImageInputSchema, LlmInputSchema } from "../../../ports/llm.ts";
import type { Llm, LlmImage, Message, PartKind, ToolCall } from "../../../ports/llm.ts";
import { checkAccepts, ensureCallIds, inputError, invalidOutput, keepOfferedCalls, mediaStats, normalizeInput, parseJsonReply, textOf } from "../shared.ts";
import { errorMap } from "./errors.ts";

const NAME = "llm/canned";

/** When a rule applies: its text is found in the text parts (`match`) and the input has an image or a file (`has`). */
type When = { match?: string | RegExp; has?: "image" | "file" };

export type CannedRule =
  | (When & { text?: string; json?: unknown; toolCalls?: (Omit<ToolCall, "id"> & { id?: string })[]; images?: LlmImage[] })
  | (When & { fail: ErrorKind; retryable?: boolean });

export type CannedOptions = {
  model?: string;
  /** The part kinds this adapter says it accepts. Default: all. A test can make one that refuses images. */
  accepts?: readonly PartKind[];
  /** What this adapter says it can return. Default: text and images. */
  produces?: readonly ("text" | "image")[];
};

export const CANNED_MODEL = "canned-1";

/** A 1x1 PNG, the default image. */
const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const defaultImage = (): LlmImage => ({ mimeType: "image/png", data: Uint8Array.from(atob(PNG_1X1), (c) => c.charCodeAt(0)) });

const tokens = (text: string): number => Math.ceil(text.length / 4);

function applies(rule: CannedRule, messages: readonly Message[]): boolean {
  const text = textOf(messages);
  if (rule.match !== undefined && !(typeof rule.match === "string" ? text.includes(rule.match) : rule.match.test(text))) return false;
  if (rule.has !== undefined && !messages.some((m) => m.role === "user" && m.parts.some((p) => p.kind === rule.has))) return false;
  return true;
}

export function createCannedLlm(rules: readonly CannedRule[], options: CannedOptions = {}): Llm {
  const model = options.model ?? CANNED_MODEL;
  const accepts = options.accepts ?? (["text", "image", "file"] as const);
  const produces = options.produces ?? (["text", "image"] as const);

  function pick(rawInput: unknown) {
    const parsed = LlmInputSchema.safeParse(rawInput);
    if (!parsed.success) return err(inputError("canned", parsed.error));
    const input = normalizeInput(parsed.data);
    const refused = checkAccepts("canned", accepts, input.messages);
    if (refused) return err(refused);
    const rule = rules.find((r) => applies(r, input.messages));
    if (!rule) return err(portError("validation", NAME, "no canned rule matches this input"));
    if ("fail" in rule) return err(portError(rule.fail, NAME, "canned failure", { retryable: rule.retryable ?? false }));
    const kept = keepOfferedCalls(ensureCallIds(rule.toolCalls ?? []), input.tools);
    const text = rule.text ?? (rule.json !== undefined ? JSON.stringify(rule.json) : "");
    const media = mediaStats(input.messages);
    const inputTokens = tokens(`${input.system ?? ""}${textOf(input.messages)}`) + Math.ceil(media.bytes / 4096);
    return ok({ text, toolCalls: kept.calls, usage: { inputTokens, outputTokens: tokens(text), droppedToolCalls: kept.dropped } });
  }

  const unexpected = (thrown: unknown) => err(portError(errorMap.map(thrown), NAME, "the canned rules could not be applied", { cause: thrown }));

  return {
    name: "canned",
    accepts,
    produces,

    async complete(input) {
      try {
        const picked = pick(input);
        return picked.ok ? ok({ ...picked.value, model }) : picked;
      } catch (thrown) {
        return unexpected(thrown);
      }
    },

    async completeJson(input, schema) {
      try {
        if (input.tools && input.tools.length > 0) return err(portError("validation", NAME, "completeJson does not take tools"));
        const picked = pick(input);
        if (!picked.ok) return picked;
        const value = parseJsonReply("canned", picked.value.text, schema);
        if (!value.ok) return err(invalidOutput("canned"));
        return ok({ value: value.value, model, usage: picked.value.usage });
      } catch (thrown) {
        return unexpected(thrown);
      }
    },

    async generateImage(input) {
      try {
        if (!produces.includes("image")) return err(portError("forbidden", NAME, "this adapter does not make images"));
        const parsed = LlmImageInputSchema.safeParse(input);
        if (!parsed.success) return err(inputError("canned", parsed.error));
        const messages: Message[] = [{ role: "user", parts: [{ kind: "text", text: parsed.data.prompt }] }];
        const rule = rules.find((r) => applies(r, messages) && ("fail" in r || r.images !== undefined));
        if (rule && "fail" in rule) return err(portError(rule.fail, NAME, "canned failure", { retryable: rule.retryable ?? false }));
        const images = rule?.images ?? Array.from({ length: parsed.data.count }, defaultImage);
        return ok({ images, model, usage: { inputTokens: tokens(parsed.data.prompt), outputTokens: 0, droppedToolCalls: 0 } });
      } catch (thrown) {
        return unexpected(thrown);
      }
    },
  };
}
