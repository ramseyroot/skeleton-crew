// Canned Llm adapter (llm-text design, adapters). No network. Rules are tried in order and the first match wins, so
// the same input always gives the same output. An input that no rule matches is a `validation` error, so a test never
// passes by accident. Token counts come from character lengths, so they are stable.

import { portError } from "../../../lib/port-error.ts";
import { err, ok } from "../../../lib/result.ts";
import type { ErrorKind } from "../../../lib/result.ts";
import { LlmInputSchema } from "../../../ports/llm.ts";
import type { Llm, LlmInput, ToolCall } from "../../../ports/llm.ts";
import { invalidOutput, keepOfferedCalls, parseJsonReply } from "../shared.ts";
import { errorMap } from "./errors.ts";

const NAME = "llm/canned";

export type CannedRule =
  | { match: string | RegExp; text?: string; json?: unknown; toolCalls?: ToolCall[] }
  | { match: string | RegExp; fail: ErrorKind; retryable?: boolean };

export const CANNED_MODEL = "canned-1";

const tokens = (text: string): number => Math.ceil(text.length / 4);

const matches = (rule: CannedRule, prompt: string): boolean => (typeof rule.match === "string" ? prompt.includes(rule.match) : rule.match.test(prompt));

export function createCannedLlm(rules: readonly CannedRule[], options: { model?: string } = {}): Llm {
  const model = options.model ?? CANNED_MODEL;

  function pick(input: LlmInput) {
    const parsed = LlmInputSchema.safeParse(input);
    if (!parsed.success) return err(portError("validation", NAME, "the input is not valid"));
    const { system, prompt, tools } = parsed.data;
    const rule = rules.find((r) => matches(r, prompt));
    if (!rule) return err(portError("validation", NAME, "no canned rule matches this prompt"));
    if ("fail" in rule) return err(portError(rule.fail, NAME, "canned failure", { retryable: rule.retryable ?? false }));
    const kept = keepOfferedCalls(rule.toolCalls ?? [], tools);
    const text = rule.text ?? (rule.json !== undefined ? JSON.stringify(rule.json) : "");
    const usage = { inputTokens: tokens(`${system ?? ""}${prompt}`), outputTokens: tokens(text), droppedToolCalls: kept.dropped };
    return ok({ text, toolCalls: kept.calls, usage });
  }

  return {
    name: "canned",

    async complete(input) {
      try {
        const picked = pick(input);
        if (!picked.ok) return picked;
        return ok({ ...picked.value, model });
      } catch (thrown) {
        return err(portError(errorMap.map(thrown), NAME, "the canned rules could not be applied", { cause: thrown }));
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
        return err(portError(errorMap.map(thrown), NAME, "the canned rules could not be applied", { cause: thrown }));
      }
    },
  };
}
