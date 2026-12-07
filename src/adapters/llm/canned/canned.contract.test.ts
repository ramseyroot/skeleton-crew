// Runs the shared Llm contract (../contract.test.ts) against the canned adapter, answered by canned rules.

import { runLlmContract } from "../contract.test.ts";
import type { Scenario } from "../contract.test.ts";
import { createCannedLlm } from "./index.ts";

const RETRYABLE = { unauthorized: false, rate_limited: true, upstream: true, validation: false, network: true } as const;
const any = /[\s\S]*/;

runLlmContract("canned", (scenario: Scenario) => {
  if (scenario.type === "fail") return createCannedLlm([{ match: any, fail: scenario.kind, retryable: RETRYABLE[scenario.kind] }]);
  if (scenario.type === "text") return createCannedLlm([{ match: any, text: "Hello from the model." }]);
  if (scenario.type === "tool-calls") return createCannedLlm([{ match: any, toolCalls: [{ name: "look_up", input: { q: "rice" } }, { name: "delete_all", input: {} }] }]);
  if (scenario.type === "image") return createCannedLlm([]);
  if (scenario.type === "json") return createCannedLlm([{ match: any, json: { blocks: [{ kind: "text", text: "Hi" }] } }]);
  return createCannedLlm([{ match: any, json: { unexpected: true } }]);
});
