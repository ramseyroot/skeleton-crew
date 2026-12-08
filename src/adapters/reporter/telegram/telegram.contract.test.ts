// Runs the reporter contract on the telegram adapter, observed through a stand-in fetch: the alert is read back
// from the message text, one fact per line (see formatTelegram).

import { createFixedClock } from "../../clock/fixed/index.ts";
import { createMemoryLogger } from "../../logger/memory/index.ts";
import type { Observed } from "../contract.test.ts";
import { runReporterContract } from "../contract.test.ts";
import { createTelegramReporter } from "./index.ts";

const clock = createFixedClock("2026-12-08T10:00:00.000Z");
const ISO = /^\d{4}-\d{2}-\d{2}T/;

function parse(text: string): Observed {
  const lines = text.split("\n");
  const head = /: (\S+) in (\S+)$/.exec(lines[0] ?? "");
  const strip = /^strip (\S+) \((.*)\)$/.exec(lines[1] ?? "");
  const out: Observed = { kind: head?.[1] ?? "", step: head?.[2] ?? "", strip: strip?.[1] ?? "", stripId: strip?.[2] ?? "", details: {} };
  for (const line of lines.slice(2)) {
    if (line.startsWith("input: ")) out.input = line.slice("input: ".length);
    else if (ISO.test(line) || /^\(\+\d+ similar suppressed\)$/.test(line)) continue;
    else if (out.message === undefined && /^\w+: /.test(line) && !/^D1_ERROR/.test(line)) {
      const [k, v] = [line.slice(0, line.indexOf(": ")), line.slice(line.indexOf(": ") + 2)];
      out.details![k] = v === "true" ? true : v === "false" ? false : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
    } else out.message = out.message === undefined ? line : `${out.message}\n${line}`;
  }
  return out;
}

function make(hang = false) {
  const sent: Observed[] = [];
  const fakeFetch = ((_url: string, init: RequestInit) => {
    sent.push(parse((JSON.parse(String(init.body)) as { text: string }).text));
    if (hang) return new Promise<Response>(() => {});
    return Promise.resolve(new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 }));
  }) as unknown as typeof fetch;
  const reporter = createTelegramReporter({
    token: "123456789:AAHfakeFAKEfakeFAKEfakeFAKEfake_123",
    chatId: "1",
    app: "demo",
    clock,
    logger: createMemoryLogger({ env: "prod", clock }),
    fetch: fakeFetch,
    sleep: async () => {},
  });
  return { reporter, observed: () => sent };
}

runReporterContract("reporter/telegram", () => make(), { sends: true, makeHanging: () => make(true) });
