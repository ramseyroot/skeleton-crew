---
status: active
created: 2026-12-07
updated: 2026-12-07
---

# Change Plan: Feature Catalog

The catalog (`docs/generated/catalog.md`) was read. This spec creates no strip and no step, and changes no existing one. It adds a command view, a catalog file and one check rule, all outside the guarded folders.

## Strips in this spec

None.

## Steps

| Step | Action | Used by (this spec) | Affected strips | Reason | Distinct from |
|---|---|---|---|---|---|

No step is created, reused or modified, so there is no shared new step and no near-duplicate to explain.

## Existing files to edit

No file in the guarded folders (`src/features`, `src/shared`, `src/ports`, `src/adapters`, `src/lib`) is edited.

Files outside the guarded folders that tasks edit or create (listed for the task `Writes:` lines):

| File | Action | Protected |
|---|---|---|
| `features.catalog.json` | new | no |
| `scripts/conformance/catalog-features.ts` | new | no |
| `scripts/conformance/feature.ts` | edit | no |
| `scripts/conformance/test/feature.test.ts` | edit | no |
| `scripts/conformance/test/rules.test.ts` | edit | no |
| `scripts/conformance/test/fixtures/R46/**` | new | no |
| `README.md` | edit | no |
| `docs/conformance-rules.md` | edit | no |

## Protected files (need the user's unlock)

| File | Action | Reason |
|---|---|---|
| `scripts/conformance/rules/R46-feature-catalog-matches.ts` | new | The new rule |
| `scripts/conformance/rules/index.ts` | edit | One import and one name for R46 |

`conformance.config.json` has no list of rules, so it is not edited.

Each protected file has its own task, which waits for the unlock.

## Affected strip tests

None.
