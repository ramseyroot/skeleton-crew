// Abilities wrapper (llm-media design, "Abilities wrapper"). Each app turns AI abilities on or off in its profile
// (`text`, `json`, `tools`, `chat`, `mediaIn`, `mediaOut`). The registry wraps every adapter with this, so a call that
// uses an ability that is off is refused with `forbidden` before any network call. It reads only the shape of the
// input (which fields are present and which part kinds there are), never part data, text or tool inputs.

import { portError } from "../../lib/port-error.ts";
import { err } from "../../lib/result.ts";
import type { Ability, Llm } from "../../ports/llm.ts";

type Json = Record<string, unknown>;
const asJson = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Whether any part of a user message, or of `parts`, is an image or a file. */
function hasMedia(input: Json): boolean {
  const kinds = (parts: unknown): boolean => list(parts).some((p) => asJson(p).kind === "image" || asJson(p).kind === "file");
  return kinds(input.parts) || list(input.messages).some((m) => kinds(asJson(m).parts));
}

/** The abilities a text call uses, besides the one for the operation itself. */
function extraAbilities(rawInput: unknown): Ability[] {
  const input = asJson(rawInput);
  const used: Ability[] = [];
  if (input.messages !== undefined) used.push("chat");
  if (list(input.tools).length > 0) used.push("tools");
  if (hasMedia(input)) used.push("mediaIn");
  return used;
}

export function limitAbilities(llm: Llm, abilities: readonly Ability[]): Llm {
  const refuse = (needed: readonly Ability[]) => {
    const missing = needed.find((a) => !abilities.includes(a));
    return missing === undefined ? null : err(portError("forbidden", `llm/${llm.name}`, `the "${missing}" ability is off for this app`));
  };
  return {
    name: llm.name,
    accepts: llm.accepts,
    produces: llm.produces,
    complete: async (input) => refuse(["text", ...extraAbilities(input)]) ?? llm.complete(input),
    completeJson: async (input, schema) => refuse(["json", ...extraAbilities(input)]) ?? llm.completeJson(input, schema),
    generateImage: async (input) => refuse(["mediaOut"]) ?? llm.generateImage(input),
  };
}
