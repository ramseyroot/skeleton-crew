// Test ports for this feature: its collections, the memory Auth adapter with two accounts (Ada and Grace), and a `canned`
// Llm. A test can pass its own Llm, or `spyLlm` to see each input and count the calls.

import { defineFeature } from "../../lib/feature.ts";
import type { Principal } from "../../lib/principal.ts";
import type { Llm, LlmInput } from "../../ports/llm.ts";
import { makeTestPorts as makeGenericTestPorts } from "../../test-utils/ports.ts";
import type { DatabaseKind } from "../../test-utils/ports.ts";
import { collections } from "./domain.ts";

export { DATABASE_KINDS } from "../../test-utils/ports.ts";
export type { DatabaseKind };

/** The feature as the tests migrate it. The real module is `feature.ts`. */
const testFeature = defineFeature({ name: "ai-chat", collections });

export async function makeTestPorts(options: { database?: DatabaseKind; llm?: Llm } = {}) {
  const base = await makeGenericTestPorts({ database: options.database, features: [testFeature] });
  if (options.llm !== undefined) base.ports.llm = options.llm;
  const ada = await base.ports.auth.createAccount({ email: "ada@example.com", password: "ada-password-123" });
  const grace = await base.ports.auth.createAccount({ email: "grace@example.com", password: "grace-password-1", role: "user" });
  const root = await base.ports.auth.createAccount({ email: "root@example.com", password: "root-password-12", role: "admin" });
  if (!ada.ok || !grace.ok || !root.ok) throw new Error("test accounts could not be created");
  const as = (a: { id: string; role: "user" | "admin" }): Principal => ({ kind: "user", accountId: a.id, role: a.role });
  return { ...base, principals: { ada: as(ada.value), grace: as(grace.value), root: as(root.value) } };
}

/** Wraps an Llm and records every `complete` input, so a test can count calls and read what was sent. */
export function spyLlm(inner: Llm): { llm: Llm; inputs: LlmInput[] } {
  const inputs: LlmInput[] = [];
  const llm: Llm = {
    name: inner.name,
    accepts: inner.accepts,
    produces: inner.produces,
    complete(input) {
      inputs.push(input);
      return inner.complete(input);
    },
    completeJson: (input, schema) => inner.completeJson(input, schema),
    generateImage: (input) => inner.generateImage(input),
  };
  return { llm, inputs };
}
