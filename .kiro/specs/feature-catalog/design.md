---
created: 2026-12-07
updated: 2026-12-07
---

# Design Document: Feature Catalog

## Overview

`pnpm feature list` reads a catalog file, `features.catalog.json`, and the feature folders. It shows each feature as `installed on`, `installed off` or `available`. A new rule, R46, keeps the catalog true. Requirements: `requirements.md` in this folder.

No file is changed by `list` or `show`. The catalog holds no state. State is worked out from the folders on each run.

### Decisions

All values were approved by the user on 2026-12-07 (`confirmed`).

| # | Decision | Value | Status |
|---|---|---|---|
| 1 | Catalog file shape | `{ "features": [ { name, summary, ports, requires } ] }` at the repo root | confirmed |
| 2 | Where code lives | Reading and state in `scripts/conformance/feature.ts`. Loading and checking the catalog in a new `scripts/conformance/catalog-features.ts` | confirmed |
| 3 | State names | Code keeps `enabled` and `disabled`. Screen says `installed on` and `installed off` | confirmed |
| 4 | `available` | A catalog entry with no folder. Worked out each time, never stored | confirmed |
| 5 | List layout | One block per feature: name, state, summary, needs. Installed ones keep strips, steps and stubs lines | confirmed |
| 6 | Order | Installed first, then available. Each group sorted by name | confirmed |
| 7 | Bad catalog | Fall back to folders only. Print `catalog could not be read: <reason>` | confirmed |
| 8 | Needs warning | After the list. Does not change the exit code | confirmed |
| 9 | `show` on an available feature | Print the catalog entry and `not installed: no folder`. Exit code 0 | confirmed |
| 10 | New rule | `R46 feature-catalog-matches` | confirmed |
| 11 | Port check | Text scan of imports from `src/ports/`, as `feature.ts` already does | confirmed |
| 12 | Severity | Error. Not applicable with no catalog and no feature folders | confirmed |
| 13 | Registration | One import and one name in `rules/index.ts`. One line in `conformance.config.json` if it lists rules | confirmed |
| 14 | Tests | List cases in `feature.test.ts`. R46 cases and fixtures in `rules.test.ts` | confirmed |
| 15 | Docs | README paragraph and limits row. R46 entry in `docs/conformance-rules.md`, same format as R45 | confirmed |

## Parts

### Catalog file

`features.catalog.json`:

```json
{
  "features": [
    {
      "name": "billing",
      "summary": "Plans, checkout, webhook and cancel.",
      "ports": ["payments", "database"],
      "requires": ["accounts"]
    }
  ]
}
```

Five entries: `accounts`, `api-keys`, `billing`, `profile`, `usage`. The port and requires values are read from the code once, when the file is first written, and then kept true by R46.

### `catalog-features.ts`

Exports:

- `readCatalog(root): { entries: CatalogEntry[] } | { error: string }`. Checks the shape: `name` is a valid feature name and unique, `summary` is one line of at most 100 characters, `ports` and `requires` are lists of text.
- `portsUsedBy(root, config, name): string[]`. Port names imported from `src/ports/` by files in the feature folder.
- `catalogProblems(root, config): string[]`. The checks R46 reports (see below).

### `feature.ts`

- `listFeatures` joins the catalog and the folders:

| Folder | Catalog | Shown as |
|---|---|---|
| yes, enabled | yes | `installed on` |
| yes, disabled | yes | `installed off` |
| yes, inconsistent | yes | `inconsistent` (shown, not hidden) |
| yes | no | state, plus `not in catalog` |
| no | yes | `available` |

- Output block per feature:

```
billing: installed on
  summary: Plans, checkout, webhook and cancel.
  needs: ports payments, database; features accounts
  strips: ...
  steps: ...
  route stubs: ...
```

An `available` block has the first three lines only. After all blocks, one `warning:` line for each on feature whose required feature is off or available.

- `showFeature`: when the name is in the catalog and has no folder, print the entry and `not installed: no folder`, return `ok`. When the name is in neither, keep today's error.
- `change` (`disable`, `enable`, `prune`) does not read or write the catalog.

### Rule R46 `feature-catalog-matches`

File `scripts/conformance/rules/R46-feature-catalog-matches.ts`. It reports an error for each of:

1. A feature folder not in the catalog.
2. A catalog `ports` value with no file in `src/ports/`.
3. A catalog `requires` value not in the catalog.
4. An installed feature that imports a port its entry does not list.
5. A catalog file that is not valid (the `readCatalog` error).

A catalog entry with no folder is not an error. With no catalog and no feature folders the rule is not applicable.

## Files

| File | Action |
|---|---|
| `features.catalog.json` | new |
| `scripts/conformance/catalog-features.ts` | new |
| `scripts/conformance/feature.ts` | edit |
| `scripts/conformance/rules/R46-feature-catalog-matches.ts` | new, protected folder |
| `scripts/conformance/rules/index.ts` | edit, protected |
| `conformance.config.json` | edit if it lists rules, protected |
| `scripts/conformance/test/feature.test.ts` | edit |
| `scripts/conformance/test/rules.test.ts` and fixtures under `test/fixtures/R46/` | edit and new |
| `README.md` | edit |
| `docs/conformance-rules.md` | edit |

Protected files wait for the user's unlock. The change plan puts them in their own task.

## Tests

- `list`: installed on, installed off, available, inconsistent, not in catalog, bad catalog, missing catalog, needs warning, no files changed.
- `show`: available feature, unknown feature.
- `prune` then `list`: the feature shows as `available`, and the catalog file is unchanged.
- R46: one failing fixture for each of the five reports, one passing fixture, one not-applicable case.
- Targeted runs only: `node --test scripts/conformance/test/feature.test.ts` and the rules test. The full `pnpm check` runs once at the end.

## Risks

- The text scan for ports can miss an import written in an unusual way. It is the same scan the isolation rule uses, so both fail the same way.
- The summaries are written by the agent. The user can reword them later.
- `feature.ts` is shared with `disable`, `enable` and `prune`. The existing tests for those must still pass after the edit.
