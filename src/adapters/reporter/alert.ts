// The shared part of the sending reporters (telegram, webhook), spec reporter-alerts, design section 4.
//
// - `buildAlert` turns a report into an `Alert`: the facts a person needs, the message and the input included.
// - `scrub` removes secrets from text: every secret value the app holds, then common secret shapes.
// - `inputText` turns any input into scrubbed, capped text.
// - `createSender` applies flood control, starts each send without awaiting it, tracks it, and offers `flush`.
//
// Nothing here throws to its caller: telemetry never fails a step or a strip.

import type { ErrorKind, StepError } from "../../lib/result.ts";
import type { Clock } from "../../ports/clock.ts";
import type { Logger } from "../../ports/logger.ts";
import type { ErrorReporter, ReportContext } from "../../ports/reporter.ts";

export const MESSAGE_MAX = 1_500;
export const INPUT_MAX = 1_000;
export const DETAIL_MAX = 200;
export const FLOOD_WINDOW_MS = 10 * 60 * 1000;
export const FLOOD_KEYS_MAX = 200;
export const SEND_TIMEOUT_MS = 5_000;

export type Alert = {
  version: 1;
  app: string;
  env: string;
  strip: string;
  stripId: string;
  step: string;
  kind: ErrorKind | "";
  retryable: boolean;
  /** Scrubbed and capped. "" when there is none. */
  message: string;
  details: Record<string, string | number | boolean>;
  /** Scrubbed and capped. "" when there is none or it was withheld. */
  input: string;
  /** ISO time from the clock. */
  at: string;
  /** Reports with the same strip, step and kind skipped by flood control since the last alert of that key. */
  suppressed: number;
};

// ---- scrubbing ------------------------------------------------------------------

const SECRET_MIN = 8;
const SECRET_KEY = /^(password|passwd|pass|token|secret|api[-_]?key|key|authorization|auth|cookie|set-cookie|signature|sig)$/i;

const PATTERNS: [RegExp, string][] = [
  // Telegram bot URLs and tokens: bot<digits>:<token>.
  [/bot\d{5,}:[A-Za-z0-9_-]{20,}/g, "bot[secret]"],
  [/\b\d{5,}:[A-Za-z0-9_-]{30,}\b/g, "[secret]"],
  // Authorization headers and bearer tokens.
  [/(authorization\s*[:=]\s*)("?)[^\s",;]+(?:\s+[^\s",;]+)?/gi, "$1$2[secret]"],
  [/\bbearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [secret]"],
  // Passwords in URLs: scheme://user:pass@host.
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[secret]@"],
  // Secret-looking query or form values.
  [/([?&;\s"'](?:api[-_]?key|key|token|secret|password|passwd|sig|signature|access_token|refresh_token)=)[^&\s"';]+/gi, "$1[secret]"],
  // JSON-ish "secret": "value" pairs.
  [/("(?:api[-_]?key|token|secret|password|passwd|authorization|signature)"\s*:\s*")[^"]*"/gi, "$1[secret]\""],
  // Long runs of base64 or hex that mix letters and digits: keys, signatures, session ids. No hyphen, so UUIDs and
  // dashed ids stay readable; a run needs a digit, so plain words and paths stay too.
  [/(?<![A-Za-z0-9+/_])(?=[A-Za-z0-9+/_]*\d)(?=[A-Za-z0-9+/_]*[A-Za-z])[A-Za-z0-9+/_]{32,}={0,2}/g, "[secret]"],
];

/** Replaces every known secret value, then common secret shapes. Never throws. */
export function scrub(text: string, secrets: readonly string[] = []): string {
  try {
    let out = String(text);
    for (const secret of secrets) {
      if (typeof secret === "string" && secret.length >= SECRET_MIN) out = out.split(secret).join("[secret]");
    }
    for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
    return out;
  } catch {
    return "";
  }
}

/** Cuts text to max characters, ending with … when cut. */
export function cap(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

function hideSecretKeys(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) throw new Error("cycle");
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => hideSecretKeys(v, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY.test(k) ? "[secret]" : hideSecretKeys(v, seen);
  }
  return out;
}

/** Any input as scrubbed text, at most max characters. "" for undefined. Never throws. */
export function inputText(input: unknown, secrets: readonly string[] = [], max: number = INPUT_MAX): string {
  if (input === undefined) return "";
  let text: string;
  try {
    const safe = hideSecretKeys(input, new WeakSet());
    text = typeof safe === "string" ? safe : (JSON.stringify(safe) ?? "");
  } catch {
    return "(input not shown)";
  }
  return cap(scrub(text, secrets), max);
}

// ---- building -------------------------------------------------------------------

export type BuildOptions = { app: string; clock: Clock; secrets: readonly string[] };

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Turns a report into an Alert. Missing or malformed parts give empty values. Never throws. */
export function buildAlert(error: StepError | null | undefined, context: ReportContext | null | undefined, options: BuildOptions): Alert {
  const e = (error ?? {}) as Partial<StepError>;
  const c = (context ?? {}) as Partial<ReportContext>;
  const details: Record<string, string | number | boolean> = {};
  try {
    for (const [k, v] of Object.entries(c.details ?? {})) {
      if (typeof v === "string") details[k] = cap(scrub(v, options.secrets), DETAIL_MAX);
      else if ((typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean") details[k] = v;
    }
  } catch {
    // Bad details are dropped.
  }
  let at = "";
  try {
    at = options.clock.now();
  } catch {
    at = "";
  }
  return {
    version: 1,
    app: options.app,
    env: str(c.env),
    strip: str(c.strip),
    stripId: str(c.stripId),
    step: str(e.step),
    kind: (str(e.kind) as ErrorKind | ""),
    retryable: e.retryable === true,
    message: cap(scrub(str(e.message), options.secrets), MESSAGE_MAX),
    details,
    input: inputText(c.input, options.secrets, INPUT_MAX),
    at,
    suppressed: 0,
  };
}

// ---- flood control --------------------------------------------------------------

/** Per instance: the same strip, step and kind is sent at most once per window. Returns the alert to send, or null. */
export function createFloodControl(clock: Clock, windowMs: number = FLOOD_WINDOW_MS, maxKeys: number = FLOOD_KEYS_MAX) {
  const seen = new Map<string, { lastSent: number; suppressed: number }>();
  return (alert: Alert): Alert | null => {
    const key = `${alert.strip}|${alert.step}|${alert.kind}`;
    let now: number;
    try {
      now = Date.parse(clock.now());
    } catch {
      now = Number.NaN;
    }
    if (!Number.isFinite(now)) return alert;
    const entry = seen.get(key);
    if (entry !== undefined && now - entry.lastSent < windowMs) {
      entry.suppressed++;
      return null;
    }
    const suppressed = entry?.suppressed ?? 0;
    seen.delete(key);
    seen.set(key, { lastSent: now, suppressed: 0 });
    while (seen.size > maxKeys) {
      const oldest = seen.keys().next().value;
      if (oldest === undefined) break;
      seen.delete(oldest);
    }
    return { ...alert, suppressed };
  };
}

// ---- sending --------------------------------------------------------------------

/** One delivery attempt's outcome. `retryAfterS` is the wait the service asked for, when it asked. */
export type Delivery = { ok: true } | { ok: false; status: number | "network" | "timeout"; retryable: boolean; retryAfterS?: number };

export type SenderOptions = {
  adapter: string;
  app: string;
  clock: Clock;
  logger: Logger;
  secrets: readonly string[];
  deliver: (alert: Alert) => Promise<Delivery>;
  /** Wait before the one retry, in ms. Tests pass a stand-in. */
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A reporter that sends each report as an alert, at most once more on a retryable failure, and tracks sends in flight. */
export function createSender(options: SenderOptions): ErrorReporter & { readonly inFlight: number } {
  const inFlight = new Set<Promise<void>>();
  const flood = createFloodControl(options.clock);
  const sleep = options.sleep ?? defaultSleep;

  const logFailure = (alert: Alert, status: string) => {
    try {
      options.logger.log({
        stripId: alert.stripId,
        step: alert.step,
        class: "reporter",
        phase: "debug",
        ok: false,
        message: `${options.adapter} alert not sent`,
        data: { adapter: options.adapter, status, strip: alert.strip },
      });
    } catch {
      // Telemetry never fails its caller.
    }
  };

  const attempt = async (alert: Alert): Promise<Delivery> => {
    try {
      return await options.deliver(alert);
    } catch {
      return { ok: false, status: "network", retryable: true };
    }
  };

  const send = async (alert: Alert): Promise<void> => {
    let result = await attempt(alert);
    if (!result.ok && result.retryable) {
      const waitS = Math.min(result.retryAfterS ?? 1, 5);
      await sleep(Math.max(0, waitS) * 1000);
      result = await attempt(alert);
    }
    if (!result.ok) logFailure(alert, String(result.status));
  };

  return {
    get inFlight() {
      return inFlight.size;
    },
    report(error, context) {
      try {
        const alert = flood(buildAlert(error, context, { app: options.app, clock: options.clock, secrets: options.secrets }));
        if (alert === null) return;
        const p: Promise<void> = send(alert).catch(() => {}).finally(() => inFlight.delete(p));
        inFlight.add(p);
      } catch {
        // Telemetry never fails its caller.
      }
    },
    flush(timeoutMs) {
      return flushAll([...inFlight], timeoutMs);
    },
  };
}

/** Resolves when every promise has settled, or after timeoutMs. Never rejects. */
export function flushAll(pending: readonly Promise<unknown>[], timeoutMs: number): Promise<void> {
  if (pending.length === 0) return Promise.resolve();
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    Promise.allSettled(pending).then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Reads a Retry-After header (seconds or an HTTP date) as seconds. */
export function retryAfterSeconds(header: string | null, now: number = Date.now()): number | undefined {
  if (header === null || header.trim() === "") return undefined;
  const n = Number(header);
  if (Number.isFinite(n) && n >= 0) return n;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, (at - now) / 1000) : undefined;
}
