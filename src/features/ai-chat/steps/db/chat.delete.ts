import { requireSignedIn } from "../../../../lib/authz.ts";
import { err, ok } from "../../../../lib/result.ts";
import { defineStep } from "../../../../lib/step.ts";
import type { BatchOp } from "../../../../ports/database.ts";
import { DeleteRequestSchema, DeletedSchema, loadOwned, loadRows } from "../../domain.ts";

/**
 * Removes a conversation and every row of it, summaries included, in one atomic batch, for its owner only. A missing and
 * a foreign conversation both answer `not_found`. When the batch fails, nothing is removed.
 */
export const deleteChat = defineStep({
  name: "db.chat.delete",
  class: "db",
  input: DeleteRequestSchema,
  output: DeletedSchema,
  permissions: { reads: ["conversations", "chat_messages"], writes: ["conversations", "chat_messages"], storage: [] },
  errors: ["unauthorized", "not_found", "network"],
  uses: ["database"],
  sensitive: true,
  run: async (input, ctx) => {
    const where = { step: "db.chat.delete", stripId: ctx.stripId };
    const who = requireSignedIn(input.principal, where);
    if (!who.ok) return who;
    const owned = await loadOwned(ctx.database.read("conversations"), who.value.accountId, input.conversationId, where);
    if (!owned.ok) return owned;
    const rows = await loadRows(ctx.database.read("chat_messages"), input.conversationId);
    if (!rows.ok) return err(rows.error);

    const ops: BatchOp[] = [
      ...rows.value.map((row): BatchOp => ({ op: "delete", collection: "chat_messages", id: row.id })),
      { op: "delete", collection: "conversations", id: input.conversationId },
    ];
    const removed = await ctx.database.batch(ops);
    if (!removed.ok) return err(removed.error);
    return ok({ deleted: true as const });
  },
});
