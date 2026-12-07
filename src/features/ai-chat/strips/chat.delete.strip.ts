import { defineStrip } from "../../../lib/strip.ts";
import { deleteChat } from "../steps/db/chat.delete.ts";

/**
 * chat.delete: the owner deletes a conversation and everything stored for it.
 *
 * Trigger:     `DELETE /api/v1/chat/conversations/{id}`. Input `{ principal, conversationId }`.
 * End states:  success   -> `{ deleted: true }`.
 *              user error -> `not_found` for a missing, an already deleted and another account's conversation (the same
 *                            answer), or not signed in.
 *              internal   -> a generic message with the stripId as a reference. Nothing was removed.
 * Side effects: one atomic batch that deletes every row of the conversation, summaries included, and the conversation.
 * Sensitive:   no message text is logged.
 */
export const chatDelete = defineStrip({
  name: "chat.delete",
  budget: { reads: ["conversations", "chat_messages"], writes: ["conversations", "chat_messages"], storage: [] },
  steps: [deleteChat],
  sensitive: true,
  invalidates: [],
  routing: {
    "db.chat.delete": { unauthorized: "toast", not_found: "toast", network: "retry:2" },
    "*": "abort",
  },
});
