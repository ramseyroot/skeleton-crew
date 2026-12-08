// The webhook reporter (spec reporter-alerts, requirement 3): POSTs each alert as JSON to ALERT_WEBHOOK_URL.
//
// - The body is the `Alert` object (`version: 1`), so a receiver can route it to Slack, Discord, a worker, anything.
// - When ALERT_WEBHOOK_SECRET is set, `x-alert-signature: sha256=<hex HMAC-SHA256 of the body>` lets the receiver
//   check the body. The secret itself is never sent, logged or put in an alert.
// - Only https URLs, except http on localhost (tests, local receivers). Any 2xx is success.
// - Sends are fire-and-forget. A script awaits `flush` before it exits.

import { createHmac } from "node:crypto";
import type { Clock } from "../../../ports/clock.ts";
import type { Logger } from "../../../ports/logger.ts";
import type { ErrorReporter } from "../../../ports/reporter.ts";
import type { Alert, Delivery } from "../alert.ts";
import { SEND_TIMEOUT_MS, createSender, retryAfterSeconds } from "../alert.ts";

export const SIGNATURE_HEADER = "x-alert-signature";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

export type WebhookUrlCheck = { ok: true; host: string } | { ok: false; problem: string };

/** Checks a webhook URL: it must parse, and be https, or http on localhost. Gives the host to check against a profile. */
export function checkWebhookUrl(raw: string): WebhookUrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, problem: "ALERT_WEBHOOK_URL is not a valid URL" };
  }
  if (url.protocol === "https:") return { ok: true, host: url.hostname };
  if (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)) return { ok: true, host: url.hostname };
  return { ok: false, problem: "ALERT_WEBHOOK_URL must use https (http only on localhost)" };
}

/** The signature header value for a body. */
export const signBody = (secret: string, body: string): string => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

export type WebhookReporterOptions = {
  url: string;
  /** Empty for no signature. */
  secret: string;
  app: string;
  clock: Clock;
  logger: Logger;
  /** Every secret value the app holds, scrubbed from alerts. The URL and the signing secret are added here too. */
  secrets?: readonly string[];
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

export function createWebhookReporter(options: WebhookReporterOptions): ErrorReporter & { readonly inFlight: number } {
  const checked = checkWebhookUrl(options.url);
  if (!checked.ok) throw new Error(checked.problem);
  const doFetch = options.fetch ?? globalThis.fetch;

  const deliver = async (alert: Alert): Promise<Delivery> => {
    const body = JSON.stringify(alert);
    const headers: Record<string, string> = { "content-type": "application/json", "user-agent": `${options.app}-reporter/1` };
    if (options.secret !== "") headers[SIGNATURE_HEADER] = signBody(options.secret, body);
    let response: Response;
    try {
      response = await doFetch(options.url, { method: "POST", headers, body, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    } catch (thrown) {
      const timeout = thrown instanceof Error && (thrown.name === "TimeoutError" || thrown.name === "AbortError");
      return { ok: false, status: timeout ? "timeout" : "network", retryable: true };
    }
    try {
      await response.body?.cancel();
    } catch {
      // The answer's body is not needed.
    }
    if (response.ok) return { ok: true };
    const retryAfterS = retryAfterSeconds(response.headers.get("retry-after"));
    return {
      ok: false,
      status: response.status,
      retryable: response.status === 429 || response.status >= 500,
      ...(retryAfterS === undefined ? {} : { retryAfterS }),
    };
  };

  return createSender({
    adapter: "webhook",
    app: options.app,
    clock: options.clock,
    logger: options.logger,
    secrets: [options.url, options.secret, ...(options.secrets ?? [])],
    deliver,
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });
}
