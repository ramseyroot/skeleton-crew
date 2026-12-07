---
created: 2026-12-07
updated: 2026-12-07
---

# Requirements Document: Feature Catalog

## Introduction

`pnpm feature list` shows only the features whose folder is in `src/features/`. After `pnpm feature prune <name>` a feature is gone from the list, so an app author cannot see which options the template offers.

This spec adds a template-owned catalog of every feature the template offers. `pnpm feature list` reads it and shows each feature as installed on, installed off, or available. It also adds a check that keeps the catalog true.

This spec does not install an `available` feature. Installing is a separate spec (`pnpm feature add`), planned after this one.

### Terms

- **Catalog**: the file `features.catalog.json` at the repo root. It names every feature the template offers.
- **Installed on**: the folder exists and the feature is enabled (existing `enabled` state).
- **Installed off**: the folder exists and the feature is disabled (existing `disabled` state).
- **Available**: the catalog names the feature, and its folder does not exist.
- **Needs**: the ports a feature uses, and the other features it requires.

### Decisions

All values below were approved by the user on 2026-12-07 (`confirmed`).

| # | Decision | Value | Status |
|---|---|---|---|
| D1 | Shown for each feature | Name, one-line job, state, needs | confirmed |
| D2 | Where the full list lives | `features.catalog.json`, kept in the template | confirmed |
| D3 | A pruned feature | Stays in the catalog and shows as `available` | confirmed |
| D4 | Installing an `available` feature | Not in this spec | confirmed |
| D5 | Keeping the catalog true | A check rule fails when catalog and folders disagree | confirmed |

---

## Requirements

### Requirement 1: The catalog file

**User Story:** As an app author, I want one file that names every feature the template offers, so that I can see my options even for features I never installed.

#### Acceptance Criteria

1. THE catalog SHALL be `features.catalog.json` at the repo root, holding a list of entries.
2. EACH entry SHALL have `name`, `summary` (one line, at most 100 characters), `ports` (names of ports in `src/ports/` the feature uses) and `requires` (names of other catalog features it needs).
3. A feature `name` SHALL follow the feature name rule (lowercase letters, digits and hyphens) and SHALL be unique in the catalog.
4. THE catalog SHALL list all five current features: `accounts`, `api-keys`, `billing`, `profile`, `usage`.
5. THE catalog SHALL hold no state. Whether a feature is on, off or available SHALL be worked out from the folders each time.

### Requirement 2: `pnpm feature list` shows every option

**User Story:** As an app author, I want the list to show installed and not installed features together, so that I know what I can have.

#### Acceptance Criteria

1. THE command SHALL show every catalog feature and every feature folder that is not in the catalog.
2. EACH feature SHALL show its name, summary, state (`installed on`, `installed off` or `available`), ports, and required features.
3. The existing detail for an installed feature (strips, steps, route stubs) SHALL still show.
4. WHEN a feature is `inconsistent` (the existing state), THEN the list SHALL show that state and not hide it.
5. WHEN a feature is on and a feature it requires is off or available, THEN the list SHALL warn, naming both.
6. WHEN the catalog file is missing or not valid JSON, THEN the command SHALL still list the folders as it does today, and SHALL say the catalog could not be read.
7. THE command SHALL change no files.

### Requirement 3: Pruning keeps the option visible

**User Story:** As an app author, I want a pruned feature to stay on the list, so that I can see it was once there and could return.

#### Acceptance Criteria

1. WHEN a feature is pruned, THEN `pnpm feature list` SHALL show it as `available`.
2. `pnpm feature prune` SHALL NOT edit the catalog.
3. WHEN `pnpm feature show <name>` is run for an `available` feature, THEN it SHALL show the catalog entry and say the folder is not installed. It SHALL NOT fail with "there is no feature".

### Requirement 4: The catalog stays true

**User Story:** As a maintainer, I want a check that fails when the catalog and the code disagree, so that the list never lies.

#### Acceptance Criteria

1. WHEN a feature folder exists and is not in the catalog, THEN the checker SHALL report an error naming the feature.
2. WHEN a catalog entry's `ports` names a port with no file in `src/ports/`, THEN the checker SHALL report an error naming both.
3. WHEN a catalog entry's `requires` names a feature not in the catalog, THEN the checker SHALL report an error.
4. WHEN an installed feature imports a port that its entry does not list, THEN the checker SHALL report an error naming the feature and the port.
5. A catalog entry with no folder SHALL NOT be an error. It is `available`.
6. A project with no `features.catalog.json` and no feature folders SHALL see the rule as not applicable.
7. THE rule SHALL have a passing and a failing fixture, as every other rule does.

### Requirement 5: Documentation

**User Story:** As an app author, I want the README and docs to say how to see my options, so that I find the command.

#### Acceptance Criteria

1. THE README SHALL say that `pnpm feature list` shows installed and available features, and that `features.catalog.json` is the source.
2. THE README limits row for Lego SHALL say that installing an `available` feature is not built yet.
3. `docs/conformance-rules.md` SHALL describe the new rule with a failing and a passing example.

### Out of scope

- `pnpm feature add` (installing an `available` feature).
- Pulling a feature from a newer version of the template.
- Listing adapters. The adapter registry is not part of this spec.

### Risk

A new check rule means editing protected rule files and `conformance.config.json`. The change plan will list them as their own task, and they wait for the user's unlock.
