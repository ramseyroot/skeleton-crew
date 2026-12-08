---
created: 2026-12-08
updated: 2026-12-08
---

# Requirements Document: Reporter Alerts

## Introduction

The `ErrorReporter` port has three adapters: `none`, `memory` and `log`. None of them reaches a person. A broken run is noticed only if someone reads the logs, and in prod the `log` reporter drops the message text, so even then the reader sees the kind and the step but not what went wrong.

This came up in `pharmadb`: the scraper used up the D1 daily write limit and nobody was told which call failed or what Cloudflare answered. Part of that is in the app (its own spec, `scrape-alerts`, in pharmadb). The part that belongs here is:

1. No adapter that sends a report anywhere.
2. Only `unexpected`, `upstream` and `network` errors are ever reported (`shouldReport`). A `rate_limited` from a provider, such as a used-up quota, is never reported, even when it stops the app.
3. `report()` is fire-and-forget. A short-lived script (a GitHub Action, a CLI) can exit before a send finishes.

This spec adds two sending adapters, `telegram` and `webhook`, a way to report an error on purpose, and a way to wait for sends before exiting.

### Terms

- **Report**: one error with its context, handed to the reporter.
- **Alert**: the message a sending adapter delivers to a person or a service.
- **Sending adapter**: `telegram` or `webhook`.
- **Flush**: waiting until every alert in flight has been sent or has timed out.

### Decisions

Values marked `confirmed` were chosen by the user on 2026-12-08. The defaults first marked `proposed` were approved by the user on 2026-12-08.

| # | Decision | Value | Status |
|---|---|---|---|
| D1 | Where alerts go | Two new adapters: `telegram` (Bot API `sendMessage`) and `webhook` (POST JSON to any URL) | confirmed |
| D2 | Using both at once | A profile may list several reporters. A report goes to each, and one failing does not stop the others | confirmed |
| D3 | Settings | `ALERT_TELEGRAM_TOKEN`, `ALERT_TELEGRAM_CHAT_ID`, `ALERT_WEBHOOK_URL`, optional `ALERT_WEBHOOK_SECRET` (sent as a header so the receiver can check it). Read from the environment only | confirmed |
| D4 | Missing settings | A profile that picks a sending adapter without its settings fails at startup, like any other bad setting | confirmed |
| D5 | Allowed hosts | `telegram` reaches `api.telegram.org`. The `webhook` host comes from `ALERT_WEBHOOK_URL`, and startup checks it against the profile's `allowedHosts` | confirmed |
| D6 | Reporting on purpose | A new `report(error, context, { force: true })`-style path, or a separate `alert()` operation, so app code can report an error that `shouldReport` would skip. The design picks one | confirmed |
| D7 | What an alert holds | App, env, strip, step, error kind, retryable, stripId, time, and the error message. The message is the point of the alert, so sending adapters keep it, unlike the `log` reporter in prod | confirmed |
| D8 | Secrets in alerts | Before sending, the message is passed through the logger's redaction for keys and tokens, and cut to 1,500 characters. A strip marked `sensitive` still sends no message text (as today) | confirmed |
| D9 | Flood control | The same strip, step and kind is sent at most once per 10 minutes per process. Later ones are counted and the count is added to the next alert | confirmed |
| D10 | Waiting before exit | A new `flush(timeoutMs)` on the port. `none`, `memory` and `log` return at once. Scripts call it before `process.exit` | confirmed |
| D11 | Send failures | A failed send is written to the logger once and never thrown, never retried more than once, never changes a step or strip result | confirmed |
| D12 | Gating | Unchanged: local and dev may only use `none` or `memory`, so development never alerts. Prod may not use `none` | confirmed (existing rule) |
| D13 | Input in alerts | An alert also carries the input that led to the error: the strip's input for automatic reports, or what app code passes. Scrubbed like the message, then cut to 1,000 characters. A `sensitive` strip sends no input. Added 2026-12-08 at the user's request | confirmed |

---

## Requirements

### Requirement 1: The port

**User Story:** As an app author, I want the reporter to be able to reach me, and to wait for that before my script ends, so that a failure in a scheduled job is not lost.

#### Acceptance Criteria

1. THE `ErrorReporter` port SHALL keep `report(error, context)`: synchronous, returns nothing, never throws.
2. THE port SHALL add `flush(timeoutMs): Promise<void>`, which resolves when every alert in flight has finished or the timeout has passed, and never rejects.
3. THE port SHALL offer a way for app code to report an error that `shouldReport` would skip (D6). Strips keep the current automatic rule.
4. THE contract suite SHALL cover `flush` and the on-purpose path for every adapter, the existing three included.

### Requirement 2: The `telegram` adapter

**User Story:** As the person running the app, I want a Telegram message when something breaks, so that I see it on my phone.

#### Acceptance Criteria

1. THE adapter SHALL send each alert with the Bot API `sendMessage` to the chat in `ALERT_TELEGRAM_CHAT_ID`.
2. THE token SHALL appear only in the request URL and SHALL NOT appear in any log line, error or alert.
3. THE message SHALL be plain text (no parse mode), so text from an error cannot break the formatting, and SHALL stay under Telegram's 4,096-character limit.
4. Tests SHALL use recorded responses (200, 400, 401, 429, 5xx, timeout) and run offline.

### Requirement 3: The `webhook` adapter

**User Story:** As the person running the app, I want alerts posted as JSON to a URL I choose, so that I can route them to Slack, Discord, a worker or anything else.

#### Acceptance Criteria

1. THE adapter SHALL POST one JSON body per alert to `ALERT_WEBHOOK_URL`, with the fields of D7 under fixed names, and a `version` field.
2. WHEN `ALERT_WEBHOOK_SECRET` is set, THE adapter SHALL send it in a header. It SHALL NOT appear in the body, the logs or errors.
3. THE adapter SHALL accept only `https` URLs, except `http://localhost` in tests.
4. Tests SHALL use recorded responses and run offline.

### Requirement 4: Content and safety

**User Story:** As the person reading an alert, I want to know which call failed and what it answered, without leaking secrets.

#### Acceptance Criteria

1. AN alert SHALL hold the fields in D7, including the error message, unless the strip is marked `sensitive`.
2. THE message SHALL be redacted (D8) and cut to 1,500 characters before it is sent.
3. Flood control (D9) SHALL apply per adapter instance.
4. A send failure SHALL follow D11.
5. AN alert SHALL carry the input that led to the error (D13), scrubbed and cut to 1,000 characters. A `sensitive` strip SHALL send no input.
6. THE strip runner SHALL pass the strip's input with its automatic reports. App code reporting on purpose MAY pass an input.

### Requirement 5: Configuration and wiring

**User Story:** As an app author, I want to turn alerts on with settings only, so that no strip or step changes.

#### Acceptance Criteria

1. THE profile schema SHALL accept `telegram` and `webhook` as reporter adapters, and several reporters at once (D2).
2. THE registry SHALL have one entry per new adapter, with its hosts (D5).
3. Startup SHALL fail with a clear problem when a chosen sending adapter's settings are missing or its host is not allowed (D4, D5).
4. THE gating rule (D12) SHALL keep holding and keep its tests.
5. `docs/provider-ports.md` and the README status table SHALL be updated, and the reporter port comment SHALL no longer call sending adapters "planned".

### Requirement 6: Out of scope

1. Hosted error trackers (Sentry and similar) stay planned.
2. Alerting on metrics (thresholds, rates) is not part of this spec.
3. Changes to `pharmadb` are in its own spec, `scrape-alerts`.
