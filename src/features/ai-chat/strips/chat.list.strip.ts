import { defineStrip } from "../../../lib/strip.ts";
import { listChats } from "../steps/db/chat.list.ts";
import { parsePage } from "../steps/pure/chat.parsePage.ts";

/**
 * chat.list: a signed-in account sees its conversations.
 *
 * Trigger:     `GET /api/v1/chat/conversations?cursor&limit`, or an app's own code. Input `{ principal, cursor?, limit? }`.
 * End states:  success   -> `{ items, nextCursor }`, newest first. Never another account's conversation.
 *              user error -> a page size outside 1 to 100, a bad cursor, or not signed in.
 *              internal   -> a generic message with the stripId as a reference.
 * Side effects: none.
 * Sensitive:   no title is logged.
 */
export const chatList = defineStrip({
  name: "chat.list",
  budget: { reads: ["conversations"], writes: [], storage: [] },
  steps: [parsePage, listChats],
  sensitive: true,
  invalidates: [],
  routing: {
    "pure.chat.parsePage": { validation: "toast", unauthorized: "toast" },
    "db.chat.list": { unauthorized: "toast", validation: "toast", network: "retry:2" },
    "*": "abort",
  },
});
