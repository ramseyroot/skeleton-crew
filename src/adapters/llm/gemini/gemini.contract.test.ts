// Runs the shared Llm contract (../contract.test.ts) against the gemini adapter, answered from the saved responses in fixtures/.

import { readFileSync } from "node:fs";
import { runLlmContract } from "../contract.test.ts";
import type { Scenario } from "../contract.test.ts";
import { createGeminiLlm } from "./index.ts";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trim();
const FIXTURE = { text: "text.json", "tool-calls": "tool-calls.json", json: "json-reply.json", "json-wrong": "json-wrong.json", image: "image.json" } as const;
const STATUS = { unauthorized: 401, rate_limited: 429, upstream: 503, validation: 400 } as const;

type Answer = { status: number; body: string } | Error;

function make(answers: Answer[]) {
  const doFetch = (async () => {
    const a = answers.shift() ?? { status: 500, body: "{}" };
    if (a instanceof Error) throw a;
    return new Response(a.body, { status: a.status });
  }) as unknown as typeof fetch;
  const made = createGeminiLlm({ apiKey: "contract-test-key", model: "gemini-test-flash", imageModel: "gemini-test-image", fetch: doFetch });
  if (!made.ok) throw new Error("the adapter could not be created");
  return made.value;
}

runLlmContract("gemini", (scenario: Scenario) => {
  if (scenario.type !== "fail") return make([{ status: 200, body: fixture(FIXTURE[scenario.type]) }]);
  if (scenario.kind === "network") return make([new Error("connection lost SECRET")]);
  return make([{ status: STATUS[scenario.kind], body: '{"error":{"message":"SECRET PROVIDER TEXT"}}' }]);
});
