import { defineStep } from "../../../../lib/step.ts";
import { ok } from "../../../../lib/result.ts";
import { OpenedSchema, PlannedSchema } from "../../domain.ts";
import { buildSystem, estimateInput, readRows, startAtUser, windowCut } from "../../pure.ts";

/**
 * Builds the input from the stored rows as the memory choice says, and says whether a summary is due.
 * With `window` the input is the last messages. With `summary` it is the stored summary in the system text and the messages
 * after the last message it covers. A summary is due when those messages pass the trigger share of the input limit and
 * the account has room under the daily cap. The last `keepRecent` messages are never summarized, and the kept part starts
 * with a user message, so a tool call is never split from its result.
 */
export const planChat = defineStep({
  name: "pure.chat.plan",
  class: "pure",
  input: OpenedSchema,
  output: PlannedSchema,
  permissions: { reads: [], writes: [], storage: [] },
  errors: [],
  sensitive: true,
  run: (input) => {
    const { settings, rows, limit } = input;
    const { entries, summary } = readRows(rows);
    const windowMessages = windowCut(entries.map((e) => e.message), settings.windowSize);
    const base = { principal: input.principal, conversationId: input.conversationId, limit, settings, windowMessages };

    if (settings.memory === "window") {
      return ok({ ...base, system: buildSystem(null), messages: windowMessages, due: null });
    }

    const after = summary === null ? entries : entries.filter((e) => e.seq > summary.coversSeq);
    const system = buildSystem(summary?.text ?? null);
    const messages = startAtUser(after.map((e) => e.message));
    if (messages.length === 0) return ok({ ...base, system, messages: windowMessages, due: null });

    const overTrigger = estimateInput(system, messages) > settings.summaryTrigger * limit;
    const hasRoom = input.usedToday < settings.dailyCap;
    if (!overTrigger || !hasRoom) return ok({ ...base, system, messages, due: null });

    let keepStart = Math.max(0, after.length - settings.keepRecent);
    while (keepStart > 0 && after[keepStart]?.message.role !== "user") keepStart -= 1;
    if (keepStart <= 0) return ok({ ...base, system, messages, due: null });

    const older = after.slice(0, keepStart);
    const upToSeq = older[older.length - 1]?.seq ?? 0;
    return ok({
      ...base,
      system,
      messages,
      due: {
        older: older.map((e) => e.message),
        keep: after.slice(keepStart).map((e) => e.message),
        previousSummary: summary?.text ?? null,
        upToSeq,
      },
    });
  },
});
