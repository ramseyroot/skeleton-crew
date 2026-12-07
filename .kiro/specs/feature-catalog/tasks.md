---
created: 2026-12-07
updated: 2026-12-07
---

# Tasks: Feature Catalog

All tasks run one at a time, in order, by the main agent. Tasks 1 to 3 run only their own test file. The full check runs once, in task 5. Each task ends with one commit named `task(feature-catalog/<id>): <title>` and a row in `progress.md`.

- [x] 1. Add the catalog file and the loader
  - Mode: sequential
  - Writes: features.catalog.json, scripts/conformance/catalog-features.ts, scripts/conformance/test/catalog-features.test.ts
  - Notes: read each feature's ports and required features from the code, then write the five entries (`accounts`, `api-keys`, `billing`, `profile`, `usage`). Test: `node --test scripts/conformance/test/catalog-features.test.ts`. Requirements 1.1 to 1.5.
- [ ] 2. Make `pnpm feature list` and `show` use the catalog
  - Mode: sequential
  - Writes: scripts/conformance/feature.ts, scripts/conformance/test/feature.test.ts
  - Notes: states, layout, order, needs warning, bad-catalog fallback, `show` on an available feature, prune then list. The existing disable, enable and prune tests must still pass. Test: `node --test scripts/conformance/test/feature.test.ts`. Requirements 2.1 to 2.7 and 3.1 to 3.3.
- [ ] 3. Add rule R46 feature-catalog-matches
  - Mode: sequential
  - Writes: scripts/conformance/rules/R46-feature-catalog-matches.ts, scripts/conformance/rules/index.ts, scripts/conformance/test/rules.test.ts, scripts/conformance/test/fixtures/R46/**
  - Notes: protected files. This task starts only after the user unlocks them. Stop and ask before starting. Test: `node --test scripts/conformance/test/rules.test.ts`. Requirements 4.1 to 4.7.
- [ ] 4. Update the docs
  - Mode: sequential
  - Writes: README.md, docs/conformance-rules.md
  - Notes: README paragraph, Lego limits row, R46 entry in the format of R45. Requirements 5.1 to 5.3.
- [ ] 5. Run the full check and finish
  - Mode: sequential
  - Writes: .kiro/specs/feature-catalog/progress.md
  - Notes: run `pnpm check` once. Fix any failure. Set the change plan to `done` in its own commit after the user reviews.
