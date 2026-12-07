---
created: 2026-11-23
updated: 2026-12-07
---

# Conformance Rules

Every rule checked by the conformance script has one section here. Violation messages end with a pointer to their section, for example `see docs/conformance-rules.md#r01-no-console`.

How to run:

- `pnpm conformance`: all rules, summary in the console, full report in `.conformance/report.md`.
- `pnpm conformance --files a.ts,b.ts`: rules tied to single files report only those files. Rules that look across files still check the whole project.
- `pnpm conformance --strict`: warnings also fail.
- `pnpm test:conformance`: the script's own tests.

Exit codes: `0` passed (warnings allowed), `1` errors found (or warnings with `--strict`), `2` the script itself failed (bad config, parse error, a rule crashed). A script failure is never reported as a pass.

A rule whose project parts do not exist yet (for example no feature with a `steps` folder, or no git repository) is listed as **not applicable**. Not applicable means not checked, not passed.

Exceptions: there are no inline disable comments. A violation can only be excepted by an entry in `conformance.exceptions.json` with the rule, the target (a step or strip name, a file path, or a glob), a reason, and a date. That file is protected: the agent cannot edit it without the user's unlock.

## Section format

Each rule section has this shape, and the meta tests check that every label is present:

```markdown
## R00 rule-name

- **Severity:** error or warning
- **Catches:** what the rule detects
- **Why:** the problem it prevents
- **Failing example:** code that triggers it
- **Passing example:** code that does not
- **Fix:** what to change
- **Limits:** for heuristic rules, what it can miss or flag wrongly (optional for exact rules)
```

## Rules

## R01 no-console

- **Severity:** error
- **Catches:** any use of `console` outside the logger adapter folder (`folders.loggerAdapter`).
- **Why:** console output in production is unstructured, unredacted, and has no stripId. Logging goes through the Logger port, whose adapter is the only code that writes to the console.
- **Failing example:** `console.log("saved", user)` in a step.
- **Passing example:** `ctx.log({ step: "db.user.save", phase: "end", ok: true })`.
- **Fix:** use the Logger port. If you are writing the logger adapter, put the file in the logger adapter folder.

## R02 no-error-as-value

- **Severity:** error
- **Catches:** in steps, strips, and adapters, a `return` inside a `catch` block that returns the caught error or its text (`e`, `e.message`, `e.stack`, `String(e)`, `e.toString()`, or `${e}` in a template), unless the returned value is a Result error object (`{ ok: false, ... }`). Anywhere: `throw` of a string or template.
- **Why:** an error returned as a plain value looks like real output to the next step. This is the "error string passed on as output" bug.
- **Failing example:** `catch (e) { return { ok: true, value: (e as Error).message }; }`
- **Passing example:** `catch (e) { return { ok: false, error: { kind: "unexpected", message: String(e) } }; }`
- **Fix:** return a Result error, or let the step wrapper catch the exception. Throw `Error` objects, never strings.
- **Limits:** pattern-based. It checks `return` statements in the catch block itself, not values passed to other functions or stored in variables first.

## R03 provider-import-boundary

- **Severity:** error
- **Catches:** an import (static, dynamic, or `require`) of a package on the `providerPackages` list from a file outside `adapters/<port>/<provider>/`. Files in the ports folder are reported by R22 instead.
- **Why:** a step that imports a driver or SDK is shaped to that provider, and switching providers means rewriting it.
- **Failing example:** `import PocketBase from "pocketbase";` in `src/features/accounts/steps/db/user.find.ts`.
- **Passing example:** the same import in `src/adapters/database/pocketbase/client.ts`.
- **Fix:** move the provider code into an adapter and call it through its port.
- **Limits:** only packages on the configured list are checked. Add new provider packages to `providerPackages`.

## R04 no-raw-queries

- **Severity:** error
- **Catches:** in steps and strips, string or template literals shaped like SQL statements (`SELECT cols FROM table`, `INSERT INTO`, `UPDATE table SET`, `DELETE FROM`, `WITH x AS (`, `CREATE TABLE`, `DROP TABLE`, `ALTER TABLE`), and templates tagged `sql`.
- **Why:** queries in steps tie them to one database engine. Queries belong inside repository adapters, behind named methods.
- **Failing example:** `const q = "SELECT id, name FROM users WHERE id = ?";` in a step.
- **Passing example:** `ctx.ports.users.findById(id)` in the step, and the SQL in `src/adapters/database/d1/users.ts`.
- **Fix:** add or use a named repository method and move the query into the adapter.
- **Limits:** pattern-based. Queries built from many string pieces, or query-builder calls, are not detected. Ordinary sentences are ignored only when they do not have a statement shape.

## R05 step-name-format

- **Severity:** error
- **Catches:** a step whose literal name does not match `<class>.<domain>.<verb>`, whose class is not in the configured `classes`, whose name starts with a different class than its `class` field, or whose file is not in `src/features/<feature>/steps/<class>/` or `src/shared/steps/<class>/`.
- **Why:** structured names keep similar steps apart and make the catalog searchable. The folder matches the class so class-specific steering loads for the right files.
- **Failing example:** `defineStep({ name: "user.find", class: "db" })`, or `name: "cache.user.find"` with `class: "db"`.
- **Passing example:** `defineStep({ name: "db.user.findByEmail", class: "db" })` in `src/features/accounts/steps/db/`.
- **Fix:** rename the step or move its file. If renaming an existing step, update the strips that use it (they are listed in the catalog).

## R06 strip-name-format

- **Severity:** error
- **Catches:** a strip whose literal name does not match `<domain>.<verb>`.
- **Why:** consistent names make strips easy to find in logs, the catalog, and change plans.
- **Failing example:** `defineStrip({ name: "Profile.save" })` or `name: "profile"`.
- **Passing example:** `defineStrip({ name: "profile.save" })`.
- **Fix:** rename the strip to lowercase-start `<domain>.<verb>`.

## R07 unique-names

- **Severity:** error
- **Catches:** two steps, or two strips, with the same name. Every location is reported.
- **Why:** names identify steps in logs, routing tables, and the catalog. A duplicate makes them ambiguous.
- **Failing example:** `db.user.find` defined in both `src/features/accounts/steps/db/a.ts` and `src/features/billing/steps/db/b.ts`.
- **Passing example:** one definition per name.
- **Fix:** reuse the existing step if it matches exactly, or give the new one a distinct name.

## R08 near-duplicate-names

- **Severity:** warning
- **Catches:** names that become equal after splitting on dots and camelCase, lowercasing, and removing the verbs in `nearDuplicateVerbs` (get, fetch, load, read, find, retrieve, lookup, query).
- **Why:** `db.user.getByEmail` next to `db.user.findByEmail` usually means a step was rebuilt instead of reused.
- **Failing example:** `db.user.findByEmail` and `db.user.getByEmail`.
- **Passing example:** `db.user.findByEmail` and `db.user.findById`.
- **Fix:** reuse the existing step, or rename one so the difference is in the name. If both must exist, record an exception with the reason.
- **Limits:** heuristic. Steps doing the same job under unrelated names are not detected.

## R09 step-must-be-defined

- **Severity:** error
- **Catches:** in steps files (not tests), an exported value that is not created with `defineStep()`: plain constants, functions, classes, default exports, and `export { x }` of such values. Type exports and re-exports from other files are allowed.
- **Why:** a step that skips `defineStep()` has no manifest, so its permissions and contract cannot be checked or listed in the catalog.
- **Failing example:** `export function helper() { ... }` in `src/features/accounts/steps/db/user.ts`.
- **Passing example:** `export const findUser = defineStep({ ... })`, with helpers kept unexported or moved to `src/lib/`.
- **Fix:** wrap the step in `defineStep()`, or move non-step helpers out of the steps folder.

## R10 step-manifest-complete

- **Severity:** error
- **Catches:** a `defineStep()` call missing any of `name`, `class`, `input`, `output`, `permissions`, `errors`, or a `permissions` object missing `reads`, `writes`, or `storage`.
- **Why:** reuse decisions compare inputs, outputs, and permissions. A missing field makes the comparison impossible.
- **Failing example:** `defineStep({ name: "db.a.one", class: "db", input: In })`.
- **Passing example:** all six fields, with `permissions: { reads: ["users"], writes: [], storage: [] }`.
- **Fix:** add the missing fields. Use empty lists for permissions the step does not need.

## R11 manifest-static

- **Severity:** error
- **Catches:** manifest fields that must be literals but are not: for steps `name`, `class`, `permissions.*`, `errors`. For strips `name`, `budget.*`, `invalidates`, and `routing` keys and values. `input` and `output` may be any expression.
- **Why:** the script reads manifests without running code. A value held in a variable cannot be checked.
- **Failing example:** `const NAME = "db.a.one"; defineStep({ name: NAME, ... })`.
- **Passing example:** `defineStep({ name: "db.a.one", ... })`.
- **Fix:** write the value inline as a string or a list of strings.

## R12 strip-routing-complete

- **Severity:** error
- **Catches:** a strip with steps and no `routing` table, or a step with no routing entry when the table has no `"*"` entry. Also a step that cannot be resolved to its `defineStep()` declaration, since its routing cannot be checked.
- **Why:** every failure needs a decided route (toast, retry, abort, continue, recover). An unrouted step's errors would be handled by accident.
- **Failing example:** `routing: { "db.user.find": { network: "retry:2" } }` in a strip that also runs `db.user.save`.
- **Passing example:** an entry for each step, or `"*": "abort"` as the fallback.
- **Fix:** add the missing entries or a `"*"` entry. Import steps directly from their files so they resolve.

## R13 strip-budget

- **Severity:** error
- **Catches:** a strip with steps and no `budget`, or a step whose `reads`, `writes`, or `storage` permissions are not allowed by the strip's budget. Storage entries in the budget may be globs: `*` matches within one folder level and `**` any depth, so `avatars/**` allows a step scoped to `avatars/user-1/*`, and `avatars/*` does not. Also unresolved steps, since their permissions cannot be checked.
- **Why:** the budget is the strip's declared scope. A step with more access than the strip needs is how a strip quietly gains write access it should not have.
- **Failing example:** budget `writes: []` with a step that declares `writes: ["users"]`.
- **Passing example:** budget `writes: ["users"]`, or a narrower step that does not write.
- **Fix:** use or create a narrower step. Widen the budget only if the strip really needs it, and say so in the change plan.

## R14 strip-invalidates

- **Severity:** error
- **Catches:** a strip containing a step that writes, with no `invalidates` property.
- **Why:** writes make cached data stale. Declaring the affected keys, even as an empty list, forces the decision to be made.
- **Failing example:** `defineStrip({ name: "profile.save", steps: [findUser, saveUser] })`.
- **Passing example:** the same with `invalidates: ["profile:{userId}"]`, or `invalidates: []` when nothing cached is affected.
- **Fix:** add `invalidates` with the cache keys the writes affect.

## R15 strip-routing-unknown-step

- **Severity:** error
- **Catches:** a routing entry (other than `"*"`) that names a step not in the strip.
- **Why:** usually a typo or a leftover after a step was replaced, which leaves the real step routed by the fallback.
- **Failing example:** `routing: { "db.user.delete": { ... } }` in a strip without that step.
- **Passing example:** routing keys that match the strip's step names.
- **Fix:** correct or remove the entry.

## R16 catalog-current

- **Severity:** error
- **Catches:** `docs/generated/catalog.json` or `catalog.md` missing, or different from what the current code generates. Not applicable until a steps folder exists.
- **Why:** the catalog is what people and agents read before creating or reusing a step. A stale catalog leads to duplicates and wrong reuse.
- **Failing example:** a new step added without regenerating the catalog.
- **Passing example:** the catalog regenerated and committed together with the step.
- **Fix:** run `pnpm conformance --write-catalog` and commit both files. Never edit them by hand.

## R17 no-widening

- **Severity:** error
- **Catches:** a step whose permissions gained an entry, or whose `input` or `output` source text changed, compared with `docs/generated/catalog.json` at git `HEAD`. Removing permissions is allowed. New steps are not compared.
- **Why:** strips that already use the step rely on its contract. Widening it silently changes every one of them.
- **Failing example:** `db.user.find` changing from `writes: []` to `writes: ["users"]`.
- **Passing example:** a new step `db.user.save` with the write permission, leaving `db.user.find` as it was.
- **Fix:** create a new narrow step. If the change is really needed, list it as `modify` in the change plan and record an exception that the user approves.
- **Limits:** input and output are compared as source text, so renaming a schema variable also counts as a change. Until a catalog is committed, there is nothing to compare against.

## R18 port-two-adapters

- **Severity:** error
- **Catches:** a port file `src/ports/<port>.ts` with fewer than two adapter folders in `src/adapters/<port>/`.
- **Why:** a port implemented by one provider only is usually shaped to that provider. The in-memory adapter also serves tests, Storybook, and offline local mode.
- **Failing example:** `src/ports/users.ts` with only `src/adapters/users/memory/`.
- **Passing example:** `src/adapters/users/memory/` and `src/adapters/users/pocketbase/`.
- **Fix:** add the missing adapter. An in-memory adapter is the usual second one.

## R19 port-contract-test

- **Severity:** error
- **Catches:** a port with no shared contract suite at `src/adapters/<port>/contract.test.ts`.
- **Why:** one suite run against every adapter is what proves adapters behave the same, so switching providers does not change steps.
- **Failing example:** `src/ports/users.ts` with adapters but no `src/adapters/users/contract.test.ts`.
- **Passing example:** `contract.test.ts` exporting a function that takes an adapter factory and runs the port's cases.
- **Fix:** write the contract suite for the port's documented behavior and error mapping.

## R20 adapter-runs-contract

- **Severity:** error
- **Catches:** an adapter folder with no test file that imports `../contract.test.ts`.
- **Why:** an adapter that does not run the shared suite can drift from the port's contract unnoticed.
- **Failing example:** `src/adapters/users/d1/` with no test, or with tests that never call the contract suite.
- **Passing example:** `src/adapters/users/d1/d1.test.ts` that imports the suite and runs it with a D1 adapter factory.
- **Fix:** add a test in the adapter folder that runs the contract suite.

## R21 adapter-error-map

- **Severity:** error
- **Catches:** an adapter folder with no `errors.ts`.
- **Why:** every provider fails differently. The error map turns provider failures into the skeleton's `ErrorKind`s so steps and routing never see provider-specific errors.
- **Failing example:** `src/adapters/users/memory/` with only `index.ts`.
- **Passing example:** the same folder with `errors.ts` exporting the mapping table.
- **Fix:** add `errors.ts` with the mapping, and cover it in the contract suite.

## R22 port-domain-types

- **Severity:** error
- **Catches:** a file in the ports folder that imports a package on the `providerPackages` list.
- **Why:** a port signature with a provider type (rows, records, SDK responses) leaks that provider into every step that uses the port.
- **Failing example:** `import type { RecordModel } from "pocketbase";` in `src/ports/users.ts`.
- **Passing example:** the port returns `User` from the app's own types.
- **Fix:** define domain types and convert inside the adapter.

## R23 profile-valid

- **Severity:** error
- **Catches:** `src/config/profiles.ts` failing to load, not exporting `profiles` and `profileSchema`, or a profile that `profileSchema.safeParse()` rejects.
- **Why:** an invalid profile fails at startup at best, or connects to the wrong services at worst.
- **Failing example:** a `dev` profile with no `env` field.
- **Passing example:** every profile parses with the schema.
- **Fix:** correct the profile. The module contract is: export `profiles` (an object of named profiles, each with `env`, `adapters`, and `allowedHosts`) and `profileSchema` with a zod-style `safeParse()`.
- **Limits:** this is the only rule that runs project code. It loads the module in a separate Node process with a 30-second limit.

## R24 local-hosts-only

- **Severity:** error
- **Catches:** no `local` profile, or a `local` profile whose `allowedHosts` include anything other than `localhost`, `127.0.0.1`, or `::1`.
- **Why:** the local profile must run offline and must never reach shared or production services.
- **Failing example:** `local: { allowedHosts: ["localhost", "db.example.com"] }`.
- **Passing example:** `local: { allowedHosts: ["localhost", "127.0.0.1"] }`.
- **Fix:** point local adapters at local files, processes, or in-memory adapters.

## R25 profile-adapter-registered

- **Severity:** error
- **Catches:** a profile that names an adapter for a port when `src/adapters/<port>/<adapter>/` does not exist.
- **Why:** a profile pointing at a missing adapter fails at startup, often only in the environment where it is used.
- **Failing example:** `adapters: { cache: "kv" }` with no `src/adapters/cache/kv/`.
- **Passing example:** every named adapter has its folder.
- **Fix:** create the adapter or correct the name.

## R26 no-prod-secrets-outside-prod

- **Severity:** error
- **Catches:** a name in `prodSecretNames` given a non-empty value in a root `.env*` file whose name does not contain `prod`. Empty placeholders, as in `.env.example`, are allowed.
- **Why:** production secrets on a development machine or in development config are how dev and prod data get mixed, or keys leak.
- **Failing example:** `PAYSTACK_SECRET_KEY=sk_live_123` in `.env.local`.
- **Passing example:** the key only in the production environment, and `PAYSTACK_SECRET_KEY=` in `.env.example`.
- **Fix:** remove the value and use a test key in non-production files. Rotate the key if it was ever committed.
- **Limits:** only root `.env*` files and configured names are checked. List production secret names in `prodSecretNames`.

## R27 destructive-script-guard

- **Severity:** error
- **Catches:** a script matching `destructiveScripts.globs` (seed, reset, migrate-down) whose text does not call the configured guard (`assertNotProd()`).
- **Why:** seeding or resetting must never run against production data.
- **Failing example:** `scripts/db/seed.ts` that writes data without a guard.
- **Passing example:** the script calls `assertNotProd()` before doing anything.
- **Fix:** call the guard at the start of the script.
- **Limits:** a text check. It confirms the call is present, not that it runs first.

## R28 coverage-valid

- **Severity:** error (unplanned items are reported as warnings)
- **Catches:** problems in app coverage files in `docs/coverage/`, found by running `scripts/check-coverage.mjs` on each: missing or duplicate rows, empty or invalid statuses, missing reasons, and `planned` references to paths that do not exist. `unplanned` items are listed as warnings.
- **Why:** the coverage file is how an app shows which of the checklist's parts it planned, skipped on purpose, or deferred. An empty status is a forgotten part.
- **Failing example:** `| 2 | Logging | planned | docs/missing.md |` when that file does not exist.
- **Passing example:** every row has a valid status and a reference or reason.
- **Fix:** fill in the row. Use `deferred` with a trigger, or `not-needed` with a reason, rather than leaving it empty.

## R29 exception-valid

- **Severity:** error
- **Catches:** an entry in `conformance.exceptions.json` that is not an object, lacks `rule`, `target`, `reason`, or `date`, names an unknown rule, or has a date not written as YYYY-MM-DD. Malformed entries never hide a violation.
- **Why:** exceptions are the only way to allow a violation. Each one must say what it allows, why, and since when.
- **Failing example:** `{ "rule": "R13", "target": "orders.cancel", "date": "2026-11-23" }` with no reason.
- **Passing example:** `{ "rule": "R13", "target": "orders.cancel", "reason": "Refund writes payments, approved for v1", "date": "2026-11-23" }`.
- **Fix:** complete the entry. The exceptions file is protected, so the user makes the change.

## R30 exception-unused

- **Severity:** warning
- **Catches:** an exception that matches no violation in a full run.
- **Why:** a stale exception would silently allow a future violation of the same kind.
- **Failing example:** an exception for a strip that has since been fixed or removed.
- **Passing example:** every exception still covers a current violation.
- **Fix:** remove the entry (the user does this, since the file is protected).
- **Limits:** skipped in `--files` runs, where some violations are filtered out before exceptions are matched.

## R31 steering-size

- **Severity:** error
- **Catches:** a steering file in `.kiro/steering/` longer than its limit (`steering.alwaysMaxLines` for files with `inclusion: always` or no front matter, `steering.otherMaxLines` for the rest), or all steering files together over 100,000 characters.
- **Why:** steering is loaded into the agent's context. Long files crowd out the work and exceed the documented resource budget for custom agents.
- **Failing example:** a 61-line `always` steering file with a 60-line limit.
- **Passing example:** short files that point to the full docs instead of copying them.
- **Fix:** move detail into `docs/` and reference it, or split by `fileMatch` pattern.

## R32 plan-reuse-matches

- **Severity:** error
- **Catches:** in a change plan that is not `done` (working copy, so drafts get early feedback), a `reuse` step that is not in the committed catalog, or whose input, output, or permissions in the current code differ from the committed catalog.
- **Why:** `reuse` is a promise that the step is used exactly as it is. If it changed, every other strip using it is affected, and the entry should be `modify`.
- **Failing example:** `| db.user.find | reuse | ...` while the code gave `db.user.find` a new write permission.
- **Passing example:** `reuse` of a step whose contract is unchanged since the last commit.
- **Fix:** change the entry to `modify` (and list its affected strips), or create a new step and mark it `new`.

## R33 plan-impact-complete

- **Severity:** error
- **Catches:** a `modify` step that is not in the committed catalog, whose "Affected strips" differ from the catalog's "used by" list, or whose affected strips' test files (by convention `x.strip.test.ts` next to `x.strip.ts`) are not all listed under "Affected strip tests".
- **Why:** the user approves a modify knowing its blast radius. A plan that leaves out an affected strip hides the risk.
- **Failing example:** `modify` of `db.user.find` listing only `profile.view` when `orders.list` also uses it.
- **Passing example:** all users of the step listed, with their test files.
- **Fix:** copy the "used by" strips from `docs/generated/catalog.md` and list their tests.

## R37 change-in-plan

- **Severity:** error
- **Catches:** a file under the guarded folders (`guardedFolders`) that exists at git `HEAD` and differs in the working tree, when no active change plan committed at `HEAD` lists it under "Existing files to edit". New files are allowed.
- **Why:** this catches unplanned edits to existing shared code after the fact, including edits made through shell commands that the protection hook cannot see.
- **Failing example:** `src/features/accounts/steps/db/user.find.ts` edited while the active plan lists only `src/features/accounts/steps/db/other.ts`.
- **Passing example:** the file listed in the active plan, committed by the user before the work.
- **Fix:** undo the change, or propose a plan update for the user to review and commit.

## R34 tasks-write-declared

- **Severity:** error
- **Catches:** an unfinished task (`- [ ]`) in a spec's `tasks.md` with no `Writes:` line.
- **Why:** the file list is what lets parallel tasks be checked for overlap, and what the worktree check compares each branch against.
- **Failing example:** a task with only a description.
- **Passing example:** `  - Writes: src/features/accounts/steps/db/user.setName.ts, src/features/accounts/steps/db/user.setName.test.ts`.
- **Fix:** list every file the task creates or edits. A folder ending in `/**` covers all files under it.

## R35 tasks-write-disjoint

- **Severity:** error
- **Catches:** two unfinished tasks in the same `tasks.md`, neither marked `Mode: sequential`, whose `Writes:` lists overlap (same file, or a folder glob covering the other's file).
- **Why:** tasks without `sequential` may run at the same time in separate worktrees. Overlapping files would conflict or overwrite.
- **Failing example:** two parallel tasks that both write `src/features/accounts/steps/db/a.ts`.
- **Passing example:** parallel tasks with separate files, and shared files handled by one sequential task.
- **Fix:** mark one of the tasks sequential, or move the shared file into its own sequential task.

## R36 parallel-new-files-only

- **Severity:** error
- **Catches:** an unfinished task not marked `Mode: sequential` whose `Writes:` list includes a file that existed when the task list was last committed (or a folder glob covering one). Files the task has created since then, in its worktree or after merging, do not count.
- **Why:** parallel work only creates new files. Edits to existing code run one at a time, so two agents never change the same code.
- **Failing example:** a parallel task writing `src/features/accounts/steps/db/a.ts`, which already exists.
- **Passing example:** the same task marked `Mode: sequential`.
- **Fix:** add `Mode: sequential` to the task.

## R38 plan-shared-new-once

- **Severity:** error
- **Catches:** a `new` step that the change plan says more than one strip in the spec uses, when it is not created by exactly one sequential task placed before the tasks of those strips. A step used by several strips is shared, so its file is found by convention: `src/shared/steps/<class>/<rest of name>.ts`. When all those strips are in one feature, the step may instead live in that feature: `src/features/<feature>/steps/<class>/<rest of name>.ts`, so deleting the feature folder still removes it. Strip tasks are found by a `Writes:` entry for `src/features/<feature>/strips/<strip>.strip.ts`.
- **Why:** without this, two parallel agents each build their own copy of the shared step.
- **Failing example:** `db.user.setName` used by `profile.save` and `profile.view`, created by a parallel task, or by no task.
- **Passing example:** task 1 (sequential) writes `src/shared/steps/db/user.setName.ts`, tasks 2 and 3 build the strips. Or, when both strips are in `demo`, task 1 writes `src/features/demo/steps/db/user.setName.ts`.
- **Fix:** give the shared step its own sequential task before the strip tasks.

## R39 plan-no-near-duplicates

- **Severity:** error
- **Catches:** a `new` step in a change plan whose name is a near-duplicate (same normalization as R08) of an existing step or of another step earlier in the plan, with no `Distinct from` note.
- **Why:** catching the duplicate in the plan is cheaper than after two steps exist.
- **Failing example:** planning `db.user.getByEmail` when `db.user.findByEmail` exists.
- **Passing example:** reusing `db.user.findByEmail`, or a `Distinct from` note explaining the difference.
- **Fix:** reuse the existing step, rename the new one, or write the note.
- **Limits:** name-based. Steps doing the same job under unrelated names are left to plan review.

## R40 progress-consistent

- **Severity:** error
- **Catches:** in each spec with a `tasks.md`: no `progress.md`; a ticked task with no `done` row; a `done` row whose commit does not exist (`this` means the commit that adds the row, and is accepted); or a task `started` and never marked `done` or `blocked` while a later task started.
- **Why:** an agent asked to continue unfinished work reads `progress.md` and `git log` to find where it stopped. A log that disagrees with the tasks or the repository sends it to the wrong place.
- **Failing example:** task 2 ticked in `tasks.md`, with no row saying it was done.
- **Passing example:** a `started` row, then a `done` row with `this`, committed together with the task's files.
- **Fix:** add the missing row, or untick the task. Mark abandoned work `blocked` with the reason.
- **Limits:** the files a row lists are not checked. Progress is append-only, and a later move, disable or prune of a feature legitimately removes files that an old row names. Git history shows what each task wrote.

## R41 docs-dated

- **Severity:** error
- **Catches:** a markdown file in `docs/` (except `docs/generated/`) or in a spec folder without `created` and `updated` front matter as YYYY-MM-DD, or whose `updated` date is earlier than the date of the last commit that changed it.
- **Why:** dates tell people and agents which documents are current.
- **Failing example:** a doc last committed on 2026-11-24 that still says `updated: 2026-11-23`.
- **Passing example:** `updated` changed whenever the file is changed.
- **Fix:** add the front matter, or set `updated` to today.

## R42 feature-isolation

- **Severity:** error
- **Catches:** an import that crosses a feature boundary. A file in one feature importing another feature. A file in `src/shared/` importing a feature. A file outside the features folder importing something inside a feature other than its `index.ts` (or its `page.tsx`, which a route stub in `src/app/` re-exports). Imports of a feature's own files, of `src/shared/`, of `src/lib/` and of `src/ports/` are fine.
- **Why:** features that reach into each other cannot be removed or changed alone. Isolation is what makes "delete the folder" a complete removal.
- **Failing example:** `src/features/accounts/steps/pure/total.ts` importing `../../../billing/domain.ts`.
- **Passing example:** the same step importing a helper from `src/shared/`, or the app's `features.ts` importing `../features/billing/index.ts`.
- **Fix:** move what both features need to `src/shared/` (a step goes to `src/shared/steps/<class>/`), or call the other feature through the app, not from inside a feature.
- **Limits:** only relative imports are followed. A path alias that points into another feature would not be seen.

## R43 step-used

- **Severity:** warning
- **Catches:** a step defined in a steps folder (not in a test) that no strip lists in `steps`, and that is not listed in a strip's `fallbacks`.
- **Why:** a step nobody uses is dead code that looks like part of the design, and it keeps a permission declaration in the catalog that no strip needs.
- **Failing example:** `pure.accounts.orphan` defined, and no strip names it.
- **Passing example:** the step listed in a strip, or in `fallbacks` of one.
- **Fix:** use the step, or delete it (`pnpm feature show <name>` lists a feature's steps).
- **Limits:** a step referenced only through an alias or a computed list is reported as unused.

## R44 registry-matches-folders

- **Severity:** error
- **Catches:** in `src/config/registry.ts`, an adapter folder (`src/adapters/<port>/<provider>/`) that the registry does not import, and an import of an adapter folder that does not exist. In `src/app/features.ts`, a listed feature with no `index.ts`, and a feature that is half enabled: listed while some of its route stubs are missing, or not listed while some of its route stubs exist. A feature that is fully disabled (not listed, no stubs) is fine.
- **Why:** the registry and the feature list are the one place a provider or a feature is switched on. A provider folder that is not imported is dead. A listing without a folder fails at startup. A half-enabled feature has a route with no data, or data with no route.
- **Failing example:** `src/adapters/cache/kv/` exists and `registry.ts` has no line for it. Or `accountsFeature` is listed but `src/app/accounts/page.tsx` is gone.
- **Passing example:** every adapter folder imported once, and each feature either listed with all its stubs or neither.
- **Fix:** add the missing line, or delete the folder or the stale line. For a feature, `pnpm feature enable <name> --yes` or `pnpm feature disable <name> --yes`. Profiles name adapters separately (R25).
- **Limits:** only imports are read. A folder imported but never used in the registry's table passes. A feature without a manifest is skipped here and reported by R45.

## R45 feature-manifest

- **Severity:** error
- **Catches:** a folder in `src/features/` without a valid `feature.json`: missing, not JSON, `name` different from the folder, `module` not an identifier, `routes` not a list of `{ stub, content }`, a route stub outside `src/app/`, or an `index.ts` that does not export the name given as `module`.
- **Why:** `pnpm feature enable` and `disable` rebuild a feature's wiring from its manifest alone. A wrong manifest makes switching a feature back on fail, or wire the wrong thing.
- **Failing example:** `src/features/shop/feature.json` with `"name": "other"`.
- **Passing example:** `{ "name": "shop", "module": "shopFeature", "routes": [{ "stub": "src/app/shop/page.tsx", "content": "..." }] }` and `index.ts` exporting `shopFeature`.
- **Fix:** correct the manifest, or export the module from `index.ts`.
- **Limits:** the export check is a text match on `export const|let|function <module>` and `export { <module> }`.

## R46 feature-catalog-matches

- **Severity:** error
- **Catches:** `features.catalog.json` that is missing or invalid while feature folders exist, a feature folder not in the catalog, a catalog `ports` value with no file in `src/ports/`, a `requires` value not in the catalog, and an installed feature that imports a port its entry does not list.
- **Why:** `pnpm feature list` reads the catalog to show every option, installed or not. A wrong catalog makes the list lie.
- **Failing example:** `src/features/shop/` exists and `features.catalog.json` has no `shop` entry.
- **Passing example:** an entry `{ "name": "shop", "summary": "...", "ports": ["database"], "requires": [] }` where `shop` imports only `src/ports/database.ts`. An entry with no folder is fine: it shows as available.
- **Fix:** add or correct the catalog entry.
- **Limits:** the port check is a text scan of relative imports. With no catalog and no feature folders the rule reports nothing, but it still counts as applicable.
