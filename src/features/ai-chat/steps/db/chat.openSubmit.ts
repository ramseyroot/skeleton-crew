import { requireSignedIn } from "../../../../lib/authz.ts";
import { err, makeError, ok } from "../../../../lib/result.ts";
import type { Result } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import { CheckedSubmitSchema, OpenedSchema } from "../../domain.ts";
import { openTurn } from "../../open.ts";
import { pendingCalls, toolRounds } from "../../pure.ts";
import type { Entry } from "../../pure.ts";
import { MAX_TOOL_ROUNDS } from "../../settings.ts";

/**
 * Opens a submit of tool results. In order: the owner check (`not_found` for a missing and a foreign conversation), the
 * row cap, the checks of the stored messages, the daily cap, and then it stores one `tool` message. The stored messages must
 * end with an assistant message that holds tool calls, the results must answer exactly those calls (the same ids and names,
 * none missing, none extra), and fewer than 5 rounds of results may have followed the last user message. A failed check
 * stores nothing.
 */
export const openSubmit = defineStep({
  name: "db.chat.openSubmit",
  class: "db",
  input: CheckedSubmitSchema,
  output: OpenedSchema,
  permissions: { reads: ["conversations", "chat_messages"], writes: ["chat_messages"], storage: [] },
  errors: ["unauthorized", "not_found", "validation", "rate_limited", "conflict", "network"],
  uses: ["database", "ids", "clock"],
  sensitive: true,
  run: async (input, ctx) => {
    const where = { step: "db.chat.openSubmit", stripId: ctx.stripId };
    const who = requireSignedIn(input.principal, where);
    if (!who.ok) return who;

    const refuse = (internal: string, userMessage: string): Result<never> =>
      err(makeError("validation", where.step, where.stripId, internal, { audience: "user", userMessage }));
    const precheck = (entries: readonly Entry[]): Result<void> => {
      const waiting = pendingCalls(entries);
      if (waiting.length === 0) return refuse("no tool calls are waiting", "No action is waiting for a result.");
      const names = new Map(waiting.map((c) => [c.id, c.name]));
      const answered = input.results.every((r) => names.get(r.callId) === r.name);
      if (!answered || input.results.length !== waiting.length) return refuse("results do not match the waiting calls", "Send one result for each waiting action.");
      if (toolRounds(entries) >= MAX_TOOL_ROUNDS) return refuse("too many tool rounds", "Too many actions in a row. Send a new message.");
      return ok(undefined);
    };

    const opened = await openTurn({
      where,
      accountId: who.value.accountId,
      conversationId: input.conversationId,
      settings: input.settings,
      role: "tool",
      message: { role: "tool", results: input.results },
      precheck,
      database: ctx.database,
      newId: () => ctx.ids.next(),
      nowIso: ctx.clock.now(),
    });
    if (!opened.ok) return opened;
    return ok({
      principal: input.principal,
      conversationId: input.conversationId,
      limit: input.limit,
      settings: input.settings,
      rows: opened.value.rows,
      usedToday: opened.value.usedToday,
    });
  },
});
