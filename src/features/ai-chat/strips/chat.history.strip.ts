import { defineStrip } from "../../../lib/strip.ts";
import { historyChat } from "../steps/db/chat.history.ts";
import { parsePage } from "../steps/pure/chat.parsePage.ts";

/**
 * chat.history: the owner reads the messages of one conversation.
 *
 * Trigger:     `GET /api/v1/chat/conversations/{id}/messages?cursor&limit&summaries=1`. Input
 *              `{ principal, conversationId, cursor?, limit?, summaries? }`.
 * End states:  success   -> `{ items, nextCursor }` in order. Summaries only when asked for.
 *              user error -> `not_found` for a missing and for another account's conversation (the same answer), a
 *                            page size outside 1 to 100, a bad cursor, or not signed in.
 *              internal   -> a generic message with the stripId as a reference.
 * Side effects: none.
 * Sensitive:   no message text is logged.
 */
export const chatHistory = defineStrip({
  name: "chat.history",
  budget: { reads: ["conversations", "chat_messages"], writes: [], storage: [] },
  steps: [parsePage, historyChat],
  sensitive: true,
  invalidates: [],
  routing: {
    "pure.chat.parsePage": { validation: "toast", unauthorized: "toast" },
    "db.chat.history": { unauthorized: "toast", not_found: "toast", validation: "toast", network: "retry:2" },
    "*": "abort",
  },
});
