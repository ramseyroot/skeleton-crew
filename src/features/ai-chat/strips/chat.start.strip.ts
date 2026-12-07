import { defineStrip } from "../../../lib/strip.ts";
import { startChat } from "../steps/db/chat.start.ts";
import { parseStart } from "../steps/pure/chat.parseStart.ts";

/**
 * chat.start: a signed-in account starts a conversation.
 *
 * Trigger:     `POST /api/v1/chat/conversations`, or an app's own code. Input `{ principal, title? }`.
 * End states:  success   -> `{ id }`.
 *              user error -> a title over 80 characters, or not signed in.
 *              internal   -> a generic message with the stripId as a reference.
 * Side effects: one write to `conversations`.
 * Sensitive:   no title is logged.
 */
export const chatStart = defineStrip({
  name: "chat.start",
  budget: { reads: [], writes: ["conversations"], storage: [] },
  steps: [parseStart, startChat],
  sensitive: true,
  invalidates: [],
  routing: {
    "pure.chat.parseStart": { validation: "toast", unauthorized: "toast" },
    "db.chat.start": { unauthorized: "toast", network: "retry:2" },
    "*": "abort",
  },
});
