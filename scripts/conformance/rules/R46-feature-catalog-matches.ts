import { CATALOG_FILE, catalogProblems } from "../catalog-features.ts";
import { violation, type Rule } from "../types.ts";

export const R46: Rule = {
  id: "R46",
  name: "feature-catalog-matches",
  severity: "error",
  needs: [],
  scope: "project",
  check(ctx) {
    // With no catalog and no feature folders there is nothing to compare, so catalogProblems returns nothing.
    return catalogProblems(ctx.root, ctx.config).map((message) => violation(R46, CATALOG_FILE, 0, message));
  },
};
