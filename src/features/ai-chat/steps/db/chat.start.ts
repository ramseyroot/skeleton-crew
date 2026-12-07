import { requireSignedIn } from "../../../../lib/authz.ts";
import { err, ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import { CheckedStartSchema, StartedSchema } from "../../domain.ts";

/** Creates a conversation for the signed-in account and returns its id. */
export const startChat = defineStep({
  name: "db.chat.start",
  class: "db",
  input: CheckedStartSchema,
  output: StartedSchema,
  permissions: { reads: [], writes: ["conversations"], storage: [] },
  errors: ["unauthorized", "conflict", "network"],
  uses: ["database", "ids"],
  sensitive: true,
  run: async (input, ctx) => {
    const who = requireSignedIn(input.principal, { step: "db.chat.start", stripId: ctx.stripId });
    if (!who.ok) return who;
    const created = await ctx.database.write("conversations").create({ id: ctx.ids.next(), accountId: who.value.accountId, title: input.title });
    if (!created.ok) return err(created.error);
    return ok({ id: created.value.id });
  },
});
