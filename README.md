# Skeleton Crew

A template for building apps like Lego, in code that is meant to last.

Built with Kiro for the Kiroween 2026 hackathon (Skeleton Crew category). It is the foundation for two applications. The first is the NAFDAC/FDA products API (it replaces Zidolia for the competition). The second is MiniCargo, now a marketplace of verified logistics companies with AI suggestions and tracking (its first plan was dropped). Each is developed in its own repository and will appear in `apps/` here. **Neither app is in this repository yet.** Zidolia stays planned for later, as an app that consumes the products API.

## The three promises

**1. Build like Lego.** Add or remove a feature or a provider cleanly, without hunting through nested code.
- A feature is a strip: one file that lists its steps, what it may touch, and what happens when a step fails.
- A provider (database, cache, storage, logging, error tracking, metrics) sits behind a port. Swapping one means one adapter folder and one setting. Steps and strips never change.
- A generated catalog lists every step and strip and who uses it, so you can see what removing something touches before you do it.

**2. Good code, not prototype code.** Every step declares its input, output and permissions. Errors are values (`Result`), never strings that look like data. Every port has a shared contract test suite that all its adapters must pass. Forty-five rules are checked by one command, and Kiro hooks stop an AI agent from finishing, or editing code its plan did not cover, until the checks pass.

**3. The parts prototypes skip.** Observability (every log line carries a strip reference, payloads are redacted in production, an error reporter and metrics with per-step timings), validated config that stops the app at startup on a bad setting, development data kept apart from production data, an offline local mode, and real tests.

## Honest status

| Promise | Built | Not built yet |
|---|---|---|
| Lego | Feature folders (one folder per feature), `pnpm feature disable/enable/prune`, ports with two or three adapters each, the catalog, permission budgets, profiles that pick adapters, rules that keep features independent and flag unused steps | Adding an adapter still means one line in the adapter registry. Installing an `available` feature and pulling a feature from a newer version of the template are not built |
| Good code | Result type, manifests, contract suites, the checker, hooks, about 760 tests (all offline) | |
| Parts prototypes skip | Logger with redaction, error reporter and metrics ports, alerts to Telegram or a webhook (with the failing input, secrets scrubbed), step and strip timings, profile gating, startup guards, offline mode | Hosted error-tracking and metrics adapters, passing the strip reference on outgoing HTTP calls, health check endpoint, audit log, alerting on metrics. Hosted error-tracking adapters stay planned. The Paystack adapter is built from documented request shapes and has not been run against a live account |

**Lego, concretely.** A feature is one folder, `src/features/<name>/`, holding its steps, strips, domain, UI, actions, page and tests, plus a small `feature.json`. `pnpm feature disable <name> --yes` switches it off (its route stub and its line in `src/app/features.ts` go, the folder stays and stays tested), `enable` switches it back on, and `prune` deletes a disabled one for good. Every command prints a plan first and refuses to run with uncommitted changes, so git can always undo it. Features cannot import each other (rule R42). `pnpm feature list` shows every feature the template offers: installed on, installed off, or available (in `features.catalog.json` but with no folder, for example after `prune`). The catalog file is the source of that list, and rule R46 keeps it true.

An illustrated summary of the build is `docs/today/index.html` (open it in a browser). Start with `docs/README.md`.

## Run it

Needs Node 24 or newer and pnpm 11.

```
pnpm install
pnpm check            # conformance rules, typecheck, all tests (about 75 s)
pnpm test             # tests only, all offline
pnpm dev              # the example page, APP_ENV=local, http://localhost:3000
pnpm storybook        # component stories, http://localhost:6006
```

`pnpm dev` creates its local database and files under `.data/local/` (ignored by git) and adds two demo users and a demo account (`demo@example.com`, local data only). No network is needed.

## Where things are

| Folder | Contents |
|---|---|
| `src/lib/` | `Result`, `defineStep`, `defineStrip`, the cache envelope |
| `src/ports/`, `src/adapters/` | Twelve ports (the original eight, plus Auth, Payments, RateLimiter and Llm) and their adapters, with contract tests. The `Llm` port takes text, images and PDFs, chat turns and tool results, and can make images. Each app turns on only the AI abilities it needs in its profile (`llm.abilities`, text and JSON by default) |
| `src/config/` | Profiles, the adapter registry, startup checks |
| `src/features/` | One folder per feature: `profile` (the example), `accounts`, `api-keys`, `billing`, `usage`, and `ai-chat` (stored chats with the model, installed off; see `docs/ai-chat.md`) |
| `src/shared/` | Steps and UI used by more than one feature |
| `src/app/` | Layout, route stubs, the feature list, the runtime |
| `scripts/conformance/` | The checker, hooks and worktree command |
| `.kiro/` | Kiro specs, steering and hooks used to build this |
| `docs/` | Design documents, decisions, and the generated catalog |

## License

Copyright (C) 2026 Ramsey Selase Gborgla.

Licensed under the GNU Affero General Public License v3.0 only (AGPL-3.0-only). See `LICENSE`.
