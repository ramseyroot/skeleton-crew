// The telegram reporter (spec reporter-alerts, requirement 2): one Bot API `sendMessage` per alert.
//
// - Plain text, no parse mode, so text from an error cannot break the formatting. Under Telegram's 4,096 characters.
// - The token is only in the request URL. It never appears in a log line, an error or an alert (the shared sender
//   logs the status only, and the token is one of the scrubbed secrets).
// - Sends are fire-and-forget. A script awaits `flush` before it exits.

import type { Clock } from "../../../ports/clock.ts";
import type { Logger } from "../../../ports/logger.ts";
import type { ErrorReporter } from "../../../ports/reporter.ts";
import type { Alert, Delivery } from "../alert.ts";
import { SEND_TIMEOUT_MS, cap, createSender } from "../alert.ts";

export const TELEGRAM_HOST = "api.telegram.org";
const TEXT_MAX = 4_000;

export type TelegramReporterOptions = {
  token: string;
  chatId: string;
  app: string;
  clock: Clock;
  logger: Logger;
  /** Every secret value the app holds, scrubbed from alerts. The token is added here too. */
  secrets?: readonly string[];
  /** Defaults to the platform fetch. Tests pass a stand-in. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

/** The message text, plain, one fact per line. */
export function formatTelegram(alert: Alert): string {
  const lines = [
    `⚠ ${alert.app} ${alert.env}: ${alert.kind || "error"} in ${alert.step || "(unknown step)"}`,
    `strip ${alert.strip || "(none)"} (${alert.stripId || "-"})`,
    ...Object.entries(alert.details).map(([k, v]) => `${k}: ${String(v)}`),
  ];
  if (alert.message !== "") lines.push(alert.message);
  if (alert.input !== "") lines.push(`input: ${alert.input}`);
  if (alert.suppressed > 0) lines.push(`(+${alert.suppressed} similar suppressed)`);
  if (alert.at !== "") lines.push(alert.at);
  return cap(lines.join("\n"), TEXT_MAX);
}

export function createTelegramReporter(options: TelegramReporterOptions): ErrorReporter & { readonly inFlight: number } {
  const doFetch = options.fetch ?? globalThis.fetch;
  const url = `https://${TELEGRAM_HOST}/bot${options.token}/sendMessage`;

  const deliver = async (alert: Alert): Promise<Delivery> => {
    let response: Response;
    try {
      response = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: options.chatId, text: formatTelegram(alert), disable_web_page_preview: true }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch (thrown) {
      const timeout = thrown instanceof Error && (thrown.name === "TimeoutError" || thrown.name === "AbortError");
      return { ok: false, status: timeout ? "timeout" : "network", retryable: true };
    }
    let body: { ok?: unknown; parameters?: { retry_after?: unknown } } = {};
    try {
      body = (await response.json()) as typeof body;
    } catch {
      body = {};
    }
    if (response.ok && body.ok === true) return { ok: true };
    const retryAfter = body.parameters?.retry_after;
    const retryable = response.status === 429 || response.status >= 500;
    return {
      ok: false,
      status: response.status,
      retryable,
      ...(typeof retryAfter === "number" && Number.isFinite(retryAfter) ? { retryAfterS: retryAfter } : {}),
    };
  };

  return createSender({
    adapter: "telegram",
    app: options.app,
    clock: options.clock,
    logger: options.logger,
    secrets: [options.token, ...(options.secrets ?? [])],
    deliver,
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });
}
