---
created: 2026-12-08
updated: 2026-12-08
---

# Design Document: Reporter Alerts

Requirements: `requirements.md` (all decisions confirmed 2026-12-08).

## 1. Overview

Two sending adapters, `telegram` and `webhook`, are added to the `ErrorReporter` port. They share one module that builds the alert, scrubs secrets, applies flood control and tracks sends in flight. The port gains `flush()` and an optional `details` field on the context. A profile turns alerts on with a new `alerts` list, and compose joins them with the profile's existing reporter into one reporter. No step or strip changes.

```
strip runner / http.ts / app code
        │  report(error, context)        (sync, never throws)
        ▼
  fan-out reporter  ── log | memory | none   (profile.adapters.reporter, unchanged)
        ├────────── telegram  ─┐
        └────────── webhook   ─┤  shared: buildAlert → scrub → cap → flood control → send (async, tracked)
                               ▼
                          flush(timeoutMs)   (scripts await this before exit)
```

## 2. Port changes (`src/ports/reporter.ts`)

```ts
export type ReportContext = {
  strip: string;
  stripId: string;
  env: string;
  /** Extra facts for the alert: job, page, source. Short scalars only. Scrubbed like the message. */
  details?: Record<string, string | number | boolean>;
  /** The input that led to the error (D13). Any value; the alert module turns it into scrubbed, capped text. */
  input?: unknown;
};

export interface ErrorReporter {
  report(error: StepError, context: ReportContext): void;
  /** Resolves when every send in flight has finished, or after timeoutMs. Never rejects. */
  flush(timeoutMs: number): Promise<void>;
}
```

Both changes are additive. `shouldReport` is unchanged.

**Input (D13).** `runStrip` (`src/lib/strip.ts`) passes the strip's input as `context.input` when it reports, and passes nothing for a `sensitive` strip (it already withholds the message there). `http.ts` passes nothing: its reports are about telemetry, not a request's body. App code passes whatever input it has.

**Reporting on purpose (D6).** `shouldReport` is applied by the strip runner and `http.ts`, not by adapters: every adapter sends whatever `report` is given. So app code that wants to report an error `shouldReport` would skip (such as a `rate_limited` that stopped a job) calls `ports.reporter.report(error, context)` itself. No new operation is needed. The port comment and `docs/provider-ports.md` will say so, and the contract suite checks that every adapter accepts any kind.

## 3. Profile and settings

### 3.1 Profile (`src/config/profiles.ts`)

`adapters.reporter` stays a single value (`none`, `memory`, `log`), so the gating rule, compose's port loop and the rules that read `adapters` keep working. A new top-level field lists the sending adapters:

```ts
alerts: z.array(z.enum(["telegram", "webhook"])).default([]),
```

This meets D2 (several reporters at once) without turning `adapters.reporter` into a list. Gating gains one line: `local` and `dev` must have `alerts: []` (D12). The default profiles keep `alerts: []`. Apps turn alerts on in their own `prod` profile.

### 3.2 Settings (`src/config/registry.ts`, `compose.ts`)

`Settings` gains four strings, empty when unset, read only by the sending adapters:

| Setting | Environment variable |
|---|---|
| `alertTelegramToken` | `ALERT_TELEGRAM_TOKEN` |
| `alertTelegramChatId` | `ALERT_TELEGRAM_CHAT_ID` |
| `alertWebhookUrl` | `ALERT_WEBHOOK_URL` |
| `alertWebhookSecret` | `ALERT_WEBHOOK_SECRET` (optional) |

### 3.3 Startup checks (D4, D5)

In `compose`, for each name in `profile.alerts`:

- `telegram`: both telegram settings must be set. Its registry entry declares `hosts: ["api.telegram.org"]`, checked by the existing host loop (run over `alerts` as well as `adapters`).
- `webhook`: `ALERT_WEBHOOK_URL` must be set and parse as a URL with `https:` (or `http:` with host `localhost` / `127.0.0.1`). Its registry entry declares `hosts: []`, and compose checks the URL's host against `allowedHosts` itself, because the host is only known from the setting.

Each failure is one problem line naming the missing variable or the host, as the existing checks do.

### 3.4 Wiring

`compose` builds the profile's reporter as today, then the sending adapters, and joins them with `createFanoutReporter([base, ...senders])` (in `src/adapters/reporter/fanout.ts`, a helper, not a selectable adapter). `report` calls each in a `try`, `flush` waits for all. When `alerts` is empty the base reporter is used unchanged.

## 4. The shared alert module (`src/adapters/reporter/alert.ts`)

### 4.1 Building an alert

```ts
export type Alert = {
  version: 1;
  app: string;
  env: string;
  strip: string;
  stripId: string;
  step: string;
  kind: ErrorKind;
  retryable: boolean;
  message: string;      // scrubbed and capped; "" when withheld (sensitive strip)
  details: Record<string, string | number | boolean>;
  input: string;        // scrubbed, capped at 1,000 characters; "" when none or withheld
  at: string;           // ISO time from the clock port
  suppressed: number;   // repeats skipped by flood control since the last alert of this key
};
```

`buildAlert(error, context, { app, clock, secrets })` never throws. A missing or malformed error or context gives empty strings, as the contract suite already feeds `null`.

### 4.2 Scrubbing (D8)

The logger's `redact` drops the whole message in prod, which defeats the alert's purpose, so alerts get their own scrubber, `scrub(text, secrets)`:

1. Every exact secret value the process knows (the four alert settings, `PAYSTACK_SECRET_KEY`, `LLM_API_KEY`, passed in as `secrets`) is replaced with `[secret]`. Values shorter than 8 characters are skipped, to avoid replacing common words.
2. Patterns: `Bearer <token>`, `Authorization: …`, URL userinfo (`https://user:pass@`), query values of `key`, `token`, `secret`, `password`, `sig`, `signature` (any case), `bot<digits>:<token>` (Telegram URLs), and runs of 32 or more base64/hex characters.
3. Cut to 1,500 characters, ending with `…` when cut.

The same scrubber runs over each `details` value (each cut to 200 characters).

The input is turned into text with `JSON.stringify` (strings kept as they are; values that cannot be stringified, such as cycles or bigints, give `"(input not shown)"`). Before stringifying, object keys whose name looks secret (`password`, `token`, `secret`, `key`, `authorization`, `cookie`, any case) have their value replaced with `[secret]`. The text is then scrubbed as above and cut to 1,000 characters. An exported `inputText(input, secrets, max)` lets apps use the same rules with a larger cap, for example to print the full input in a script's log. Table-driven tests cover each pattern and a set of plain error texts that must pass through unchanged (for example Cloudflare's daily-limit message).

### 4.3 Flood control (D9)

Key: `strip|step|kind`. Per adapter instance, a map from key to `{ lastSent, suppressed }`. A report whose key was sent less than 10 minutes ago (by the clock port) increments `suppressed` and sends nothing. The next alert for that key carries the count and resets it. The map holds at most 200 keys; the oldest is dropped beyond that.

### 4.4 Sending and flush (D10, D11)

`createSender({ send, logger })` keeps a `Set` of promises in flight. `report` builds the alert, applies flood control, then starts `send(alert)` without awaiting it, adds the promise to the set and removes it when it settles. `send`:

- uses the `fetch` passed in (tests pass a stand-in), with `AbortSignal.timeout(5000)`;
- on a network error, 429 or 5xx, retries once after `min(retry_after, 5) s` (Telegram gives `parameters.retry_after`; webhook uses the `Retry-After` header) or 1 s;
- on final failure writes one logger entry (`class: "reporter"`, `phase: "debug"`, `ok: false`, the status and adapter name, never the URL or token) and resolves.

`flush(timeoutMs)` races `Promise.allSettled([...inFlight])` against a timer and always resolves. `none`, `memory` and `log` return a resolved promise.

## 5. The adapters

### 5.1 `telegram` (`src/adapters/reporter/telegram/`)

- POST `https://api.telegram.org/bot<token>/sendMessage` with `{ chat_id, text, disable_web_page_preview: true }`. No `parse_mode`, so error text cannot break formatting.
- Text layout (plain, under 4,096 characters):

  ```
  ⚠ <app> <env>: <kind> in <step>
  strip <strip> (<stripId>)
  <key>: <value>            one line per details entry
  <message>
  input: <input>             only when there is one
  (+<n> similar suppressed)  only when suppressed > 0
  <at>
  ```

- `errors.ts` maps nothing (as `log`), with the same comment.
- Files: `index.ts`, `errors.ts`, `telegram.test.ts` (recorded answers: 200, 400 bad chat, 401 bad token, 429 with `retry_after`, 500, timeout; the token never appears in logs), `telegram.contract.test.ts`.

### 5.2 `webhook` (`src/adapters/reporter/webhook/`)

- POST the `Alert` object as JSON to `ALERT_WEBHOOK_URL`, `content-type: application/json`, `user-agent: <app>-reporter/1`.
- When the secret is set: header `x-alert-signature: sha256=<hex HMAC-SHA256 of the body with the secret>`, so the receiver can check the body without the secret ever being sent. (This replaces "the secret in a header" from requirement 3.2 with a signature, which meets the same need and keeps the secret off the wire. Flagged for review.)
- Any 2xx is success.
- Files: `index.ts`, `errors.ts`, `webhook.test.ts` (recorded answers, signature check, `http:` refused except localhost), `webhook.contract.test.ts`.

## 6. Contract suite (`src/adapters/reporter/contract.test.ts`)

Added tests, run for all five adapters:

1. `flush` resolves for an idle reporter, and after reports.
2. `flush` resolves within its timeout even when a send never finishes (sending adapters get a `fetch` that hangs).
3. `report` accepts every error kind, `rate_limited` included (on-purpose reporting).
4. `details` and `input` reach what the adapter keeps (`observed`), scrubbed and capped.
5. The strip runner passes the input for a normal strip and none for a `sensitive` strip (in `tests/lib/strip.test.ts`).

`ReporterHarness` gains an optional `fetch` stand-in so the sending adapters can be observed offline.

## 7. Docs

- `src/ports/reporter.ts` comment: sending adapters exist; `shouldReport` is the runner's rule; app code may report on purpose.
- `docs/provider-ports.md`: the reporter section lists `telegram` and `webhook`, the four variables, the alert JSON (`version: 1`), the signature header and how to call `flush` in a script.
- `docs/environments.md`: the `alerts` profile field and its gating.
- README status table: alerting moves from "Not built yet" to "Built" (Telegram and webhook). Hosted error tracking stays planned.

## 8. Risks

- **A script exits before an alert is sent.** Covered only if the script calls `flush`. The docs show it, and pharmadb's spec adds it to both scrapers.
- **Secrets in error text from providers we have not seen.** The scrubber removes known values and common shapes, but cannot know every secret format. The exact-value step covers every secret the app itself holds.
- **Alert storms.** Flood control is per process. A scheduled job that fails every run still sends one alert per run, which is the wanted behaviour.
