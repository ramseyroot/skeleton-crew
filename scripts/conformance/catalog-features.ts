// The feature catalog: every feature the template offers, installed or not (feature-catalog design).
// `features.catalog.json` holds names, summaries and needs. It holds no state: on, off and available are worked out
// from the feature folders each time.

import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { Config } from "./config.ts";
import { featureFolders } from "./layout.ts";
import { walk } from "./files.ts";

export const CATALOG_FILE = "features.catalog.json";

export type CatalogEntry = { name: string; summary: string; ports: string[]; requires: string[] };
export type CatalogResult = { entries: CatalogEntry[] } | { error: string };

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const isTextList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

export function catalogExists(root: string): boolean {
  return existsSync(join(root, CATALOG_FILE));
}

/** Reads and checks the catalog file. Returns the entries, or the first problem found. */
export function readCatalog(root: string): CatalogResult {
  const file = join(root, CATALOG_FILE);
  if (!existsSync(file)) return { error: `${CATALOG_FILE} does not exist` };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { error: `${CATALOG_FILE} is not valid JSON` };
  }
  const list = (raw as { features?: unknown } | null)?.features;
  if (!Array.isArray(list)) return { error: `${CATALOG_FILE}: "features" must be a list` };
  const entries: CatalogEntry[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const e = item as Partial<CatalogEntry> | null;
    if (!e || typeof e !== "object") return { error: `${CATALOG_FILE}: each feature must be an object` };
    if (typeof e.name !== "string" || !NAME.test(e.name)) return { error: `${CATALOG_FILE}: "name" must be lowercase letters, digits and hyphens (got ${JSON.stringify(e.name)})` };
    if (seen.has(e.name)) return { error: `${CATALOG_FILE}: feature "${e.name}" appears twice` };
    seen.add(e.name);
    if (typeof e.summary !== "string" || e.summary === "" || e.summary.includes("\n") || e.summary.length > 100) {
      return { error: `${CATALOG_FILE}: "${e.name}" needs a one-line "summary" of at most 100 characters` };
    }
    if (!isTextList(e.ports)) return { error: `${CATALOG_FILE}: "${e.name}": "ports" must be a list of text` };
    if (!isTextList(e.requires)) return { error: `${CATALOG_FILE}: "${e.name}": "requires" must be a list of text` };
    entries.push({ name: e.name, summary: e.summary, ports: e.ports, requires: e.requires });
  }
  return { entries };
}

const PORT_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']*)["']/g;

/** Port names (files in the ports folder) that the files of a feature import. Same text scan as feature.ts. */
export function portsUsedBy(root: string, config: Config, name: string): string[] {
  const dir = `${config.folders.features}/${name}`;
  const used = new Set<string>();
  for (const file of walk(root, dir).filter((f) => /\.(ts|tsx)$/.test(f))) {
    const text = readFileSync(join(root, file), "utf8");
    for (const m of text.matchAll(PORT_IMPORT)) {
      const target = posix.normalize(posix.join(posix.dirname(file), m[1] as string));
      if (target.startsWith(`${config.folders.ports}/`)) used.add(posix.basename(target).replace(/\.tsx?$/, ""));
    }
  }
  return [...used].sort();
}

/** What does not match between the catalog, the ports folder and the feature folders. Empty when all is well. */
export function catalogProblems(root: string, config: Config): string[] {
  const folders = featureFolders(root, config.folders);
  if (!catalogExists(root) && folders.length === 0) return [];
  const result = readCatalog(root);
  if ("error" in result) return [result.error];
  const names = new Set(result.entries.map((e) => e.name));
  const problems: string[] = [];
  for (const f of folders) if (!names.has(f)) problems.push(`feature "${f}" has a folder but is not in ${CATALOG_FILE}`);
  for (const e of result.entries) {
    for (const p of e.ports) {
      if (!existsSync(join(root, config.folders.ports, `${p}.ts`))) problems.push(`"${e.name}" lists port "${p}", but ${config.folders.ports}/${p}.ts does not exist`);
    }
    for (const r of e.requires) if (!names.has(r)) problems.push(`"${e.name}" requires "${r}", which is not in ${CATALOG_FILE}`);
    if (folders.includes(e.name)) {
      for (const p of portsUsedBy(root, config, e.name)) {
        if (!e.ports.includes(p)) problems.push(`feature "${e.name}" imports port "${p}", but its ${CATALOG_FILE} entry does not list it`);
      }
    }
  }
  return problems;
}
