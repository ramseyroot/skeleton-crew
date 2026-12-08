// Runs the reporter contract on the webhook adapter, observed through a stand-in fetch: the alert is the JSON body.

import { createFixedClock } from "../../clock/fixed/index.ts";
import { createMemoryLogger } from "../../logger/memory/index.ts";
import type { Alert } from "../alert.ts";
import type { Observed } from "../contract.test.ts";
import { runReporterContract } from "../contract.test.ts";
import { createWebhookReporter } from "./index.ts";

const clock = createFixedClock("2026-12-08T10:00:00.000Z");

function make(hang = false) {
  const sent: Observed[] = [];
  const fakeFetch = ((_url: string, init: RequestInit) => {
    const a = JSON.parse(String(init.body)) as Alert;
    sent.push({ kind: a.kind, step: a.step, stripId: a.stripId, strip: a.strip, message: a.message, details: a.details, input: a.input });
    if (hang) return new Promise<Response>(() => {});
    return Promise.resolve(new Response(null, { status: 204 }));
  }) as unknown as typeof fetch;
  const reporter = createWebhookReporter({
    url: "https://hooks.example.com/alerts",
    secret: "whsec_0123456789abcdef",
    app: "demo",
    clock,
    logger: createMemoryLogger({ env: "prod", clock }),
    fetch: fakeFetch,
    sleep: async () => {},
  });
  return { reporter, observed: () => sent };
}

runReporterContract("reporter/webhook", () => make(), { sends: true, makeHanging: () => make(true) });
