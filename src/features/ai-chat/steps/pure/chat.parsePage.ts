import { err, makeError, ok } from "../../../../lib/result.ts";
import { requireSignedIn } from "../../../../lib/authz.ts";
import { defineStep } from "../../../../lib/step.ts";
import { CheckedPageSchema, PageRequestSchema } from "../../domain.ts";

/** Checks who is asking and the page: `limit` is a whole number from 1 to 100 (20 when left out), and `cursor` is text or none. */
export const parsePage = defineStep({
  name: "pure.chat.parsePage",
  class: "pure",
  input: PageRequestSchema,
  output: CheckedPageSchema,
  permissions: { reads: [], writes: [], storage: [] },
  errors: ["validation", "unauthorized"],
  sensitive: true,
  run: (input, ctx) => {
    const who = requireSignedIn(input.principal, { step: "pure.chat.parsePage", stripId: ctx.stripId });
    if (!who.ok) return who;
    const limit = input.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return err(
        makeError("validation", "pure.chat.parsePage", ctx.stripId, `page size of ${limit}`, {
          audience: "user",
          userMessage: "Choose a page size from 1 to 100.",
        }),
      );
    }
    const cursor = input.cursor === undefined || input.cursor === null || input.cursor === "" ? null : input.cursor;
    return ok({
      principal: input.principal,
      conversationId: input.conversationId ?? null,
      cursor,
      limit,
      summaries: input.summaries === true,
    });
  },
});
