import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogProblems, portsUsedBy, readCatalog } from "../catalog-features.ts";
import { loadConfig } from "../config.ts";
import { makeProject, repoRoot } from "./helpers.ts";

const entry = (over: Record<string, unknown> = {}) => ({ name: "shop", summary: "Sells things.", ports: ["database"], requires: [], ...over });
const catalog = (...entries: unknown[]): string => JSON.stringify({ features: entries });

const base = (): Record<string, string> => ({
  "src/ports/database.ts": "export type Database = {};\n",
  "src/features/shop/index.ts": "import type { Database } from '../../ports/database.ts';\nexport const shopFeature = {} as Database;\n",
  "features.catalog.json": catalog(entry()),
});

test("the repository catalog is valid and matches the folders", () => {
  const r = readCatalog(repoRoot);
  assert.ok("entries" in r, JSON.stringify(r));
  assert.deepEqual(r.entries.map((e) => e.name).sort(), ["accounts", "ai-chat", "api-keys", "billing", "profile", "usage"]);
  assert.deepEqual(catalogProblems(repoRoot, loadConfig(repoRoot)), []);
});

test("readCatalog reports a missing file, bad JSON and bad entries", () => {
  const p = makeProject({});
  try {
    assert.match((readCatalog(p.dir) as { error: string }).error, /does not exist/);
    p.write("features.catalog.json", "{ nope");
    assert.match((readCatalog(p.dir) as { error: string }).error, /not valid JSON/);
    p.write("features.catalog.json", JSON.stringify({}));
    assert.match((readCatalog(p.dir) as { error: string }).error, /"features" must be a list/);
    p.write("features.catalog.json", catalog(entry({ name: "Shop" })));
    assert.match((readCatalog(p.dir) as { error: string }).error, /lowercase/);
    p.write("features.catalog.json", catalog(entry(), entry()));
    assert.match((readCatalog(p.dir) as { error: string }).error, /appears twice/);
    p.write("features.catalog.json", catalog(entry({ summary: "x".repeat(101) })));
    assert.match((readCatalog(p.dir) as { error: string }).error, /summary/);
    p.write("features.catalog.json", catalog(entry({ summary: "two\nlines" })));
    assert.match((readCatalog(p.dir) as { error: string }).error, /summary/);
    p.write("features.catalog.json", catalog(entry({ ports: "database" })));
    assert.match((readCatalog(p.dir) as { error: string }).error, /"ports"/);
    p.write("features.catalog.json", catalog(entry({ requires: [1] })));
    assert.match((readCatalog(p.dir) as { error: string }).error, /"requires"/);
  } finally {
    p.cleanup();
  }
});

test("portsUsedBy finds the ports a feature imports", () => {
  const p = makeProject(base());
  try {
    assert.deepEqual(portsUsedBy(p.dir, loadConfig(p.dir), "shop"), ["database"]);
  } finally {
    p.cleanup();
  }
});

test("catalogProblems is empty when all matches, and an available entry is not a problem", () => {
  const p = makeProject({ ...base(), "features.catalog.json": catalog(entry(), entry({ name: "blog", ports: [] })) });
  try {
    assert.deepEqual(catalogProblems(p.dir, loadConfig(p.dir)), []);
  } finally {
    p.cleanup();
  }
});

test("catalogProblems names a folder missing from the catalog", () => {
  const p = makeProject({ ...base(), "features.catalog.json": catalog() });
  try {
    assert.match(catalogProblems(p.dir, loadConfig(p.dir)).join("\n"), /feature "shop" has a folder but is not in/);
  } finally {
    p.cleanup();
  }
});

test("catalogProblems names an unknown port, an unknown required feature and an unlisted port import", () => {
  const p = makeProject({ ...base(), "features.catalog.json": catalog(entry({ ports: ["nope"], requires: ["ghost"] })) });
  try {
    const text = catalogProblems(p.dir, loadConfig(p.dir)).join("\n");
    assert.match(text, /lists port "nope"/);
    assert.match(text, /requires "ghost"/);
    assert.match(text, /imports port "database", but/);
  } finally {
    p.cleanup();
  }
});

test("catalogProblems has nothing to say with no catalog and no features", () => {
  const p = makeProject({});
  try {
    assert.deepEqual(catalogProblems(p.dir, loadConfig(p.dir)), []);
  } finally {
    p.cleanup();
  }
});
