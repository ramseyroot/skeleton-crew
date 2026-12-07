// Test ports for this feature: its collections, the memory Auth adapter with two accounts (Ada and Grace), and a `canned`
// Llm. A test can pass its own Llm, or `spyLlm` to see each input and count the calls.

import { defineFeature } from "../../lib/feature.ts";
import type { Principal } from "../../lib/principal.ts";
import type { Llm, LlmInput } from "../../ports/llm.ts";
import { makeTestPorts as makeGenericTestPorts } from "../../test-utils/ports.ts";
import type { DatabaseKind } from "../../test-utils/ports.ts";
import type { ChatMessage as Message } from "./domain.ts";
import type { Ports } from "../../lib/step.ts";
import { createCannedLlm } from "../../adapters/llm/canned/index.ts";
import type { CannedRule } from "../../adapters/llm/canned/index.ts";
import { collections } from "./domain.ts";
import { dayKeyOf, resolveSettings, slotOf, summarySlotOf } from "./pure.ts";
import type { ChatSettings, StoredRow } from "./domain.ts";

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

/** The settings of `settings.ts` as one object, with any change a test needs. */
export function testSettings(change: Partial<ChatSettings> = {}): ChatSettings {
  return resolveSettings(change);
}

export const userMsg = (text: string): Message => ({ role: "user", parts: [{ kind: "text", text }] });
export const assistantMsg = (text: string, calls?: { id: string; name: string; input: unknown }[]): Message =>
  calls ? { role: "assistant", parts: text === "" ? [] : [{ kind: "text", text }], toolCalls: calls } : { role: "assistant", parts: [{ kind: "text", text }] };
export const toolMsg = (id: string, result: unknown, name = "lookup"): Message => ({ role: "tool", results: [{ callId: id, name, result }] });

/** A stored row for a message, as the steps receive it. */
export function messageRow(seq: number, message: Message): StoredRow {
  return { id: `row-${seq}`, seq, kind: "message", role: message.role, content: JSON.stringify(message), createdAt: "2026-11-23T12:00:00.000Z" };
}

/** A stored row for a summary. */
export function summaryRow(coversSeq: number, text: string): StoredRow {
  return { id: `sum-${coversSeq}`, seq: 0, kind: "summary", role: "summary", content: JSON.stringify({ text, coversSeq }), createdAt: "2026-11-23T12:00:00.000Z" };
}

/** Writes a conversation and its rows straight into the database, as a test's starting point. Seq numbers start at 1. */
export async function seedConversation(
  ports: Ports,
  accountId: string,
  conversationId: string,
  messages: Message[],
  summaries: { coversSeq: number; text: string }[] = [],
): Promise<void> {
  const created = await ports.database.write("conversations").create({ id: conversationId, accountId, title: null });
  if (!created.ok) throw new Error(`conversation not seeded: ${created.error.kind}`);
  const dayKey = dayKeyOf(accountId, ports.clock.now());
  const rows = [
    ...messages.map((m, i) => ({ seq: i + 1, slot: slotOf(conversationId, i + 1), kind: "message", role: m.role, content: JSON.stringify(m) })),
    ...summaries.map((s) => ({ seq: 0, slot: summarySlotOf(conversationId, s.coversSeq), kind: "summary", role: "summary", content: JSON.stringify(s) })),
  ];
  let n = 0;
  for (const row of rows) {
    n += 1;
    const r = await ports.database.write("chat_messages").create({ id: `${conversationId}-row-${n}`, conversationId, accountId, dayKey, ...row });
    if (!r.ok) throw new Error(`row not seeded: ${r.error.kind}`);
  }
}

/**
 * An Llm that answers its calls in order: the first call gets the first rule, the second the second, and the last rule
 * repeats. The canned adapter does not read tool results, so a test that goes through several rounds needs this.
 */
export function scriptedLlm(script: readonly CannedRule[]): Llm {
  let calls = 0;
  const answer = (input: LlmInput) => {
    const rule = script[Math.min(calls, script.length - 1)];
    calls += 1;
    return createCannedLlm([{ match: /[\s\S]*/, ...rule }]).complete(input);
  };
  const base = createCannedLlm([{ match: /[\s\S]*/, text: "unused" }]);
  return { ...base, name: "canned", complete: answer };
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
