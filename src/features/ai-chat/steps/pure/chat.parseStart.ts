import { requireSignedIn } from "../../../../lib/authz.ts";
import { err, makeError, ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import { CheckedStartSchema, StartRequestSchema } from "../../domain.ts";
import { MAX_TITLE_CHARS } from "../../settings.ts";

/** Checks who is asking and the title: none, or 1 to 80 characters after trimming. A blank title is none. */
export const parseStart = defineStep({
  name: "pure.chat.parseStart",
  class: "pure",
  input: StartRequestSchema,
  output: CheckedStartSchema,
  permissions: { reads: [], writes: [], storage: [] },
  errors: ["validation", "unauthorized"],
  sensitive: true,
  run: (input, ctx) => {
    const who = requireSignedIn(input.principal, { step: "pure.chat.parseStart", stripId: ctx.stripId });
    if (!who.ok) return who;
    const title = (input.title ?? "").trim();
    if (title.length > MAX_TITLE_CHARS) {
      return err(
        makeError("validation", "pure.chat.parseStart", ctx.stripId, `title has ${title.length} characters`, {
          audience: "user",
          userMessage: `Keep the title to ${MAX_TITLE_CHARS} characters or fewer.`,
        }),
      );
    }
    return ok({ principal: input.principal, title: title === "" ? null : title });
  },
});
