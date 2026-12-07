import { defineStrip } from "../../../lib/strip.ts";
import { replyChat } from "../steps/api/chat.reply.ts";
import { summarizeChat } from "../steps/api/chat.summarize.ts";
import { openSend } from "../steps/db/chat.openSend.ts";
import { saveReply } from "../steps/db/chat.saveReply.ts";
import { saveSummary } from "../steps/db/chat.saveSummary.ts";
import { finalInput } from "../steps/pure/chat.finalInput.ts";
import { parseSend } from "../steps/pure/chat.parseSend.ts";
import { planChat } from "../steps/pure/chat.plan.ts";

/**
 * chat.send: a signed-in owner sends one message and gets the model's reply.
 *
 * Trigger:     `POST /api/v1/chat/conversations/{id}/messages`, or an app's own code. Input
 *              `{ principal, conversationId, text, inputLimit? }`.
 * End states:  success   -> `{ text, pending, model, usage }`. `pending` holds the tool calls the model asked for. The
 *                           feature runs none: the app runs each one, then calls chat.submitResults.
 *              user error -> `not_found` (missing and foreign conversations answer the same), a message of 0 or over
 *                            4000 characters, a bad input limit, a message too long for the input limit, a full
 *                            conversation, tool calls still waiting for results, the daily cap (`rate_limited`), a send at
 *                            the same time (`conflict`, retry), or not signed in.
 *              internal   -> the model's error with its kind and retry flag (`forbidden` when the profile lacks the `chat`
 *                            ability). The user message stays stored and no assistant message is stored.
 * Side effects: the user row, a summary row when one is made, and the assistant row. The conversation's update time.
 * Sensitive:   no message text, summary text, tool input or tool result is logged or put in an error.
 * Model calls: one for the reply, and one more when a summary is due (the `summary` memory choice).
 */
export const chatSend = defineStrip({
  name: "chat.send",
  budget: { reads: ["conversations", "chat_messages"], writes: ["conversations", "chat_messages"], storage: [] },
  steps: [parseSend, openSend, planChat, summarizeChat, saveSummary, finalInput, replyChat, saveReply],
  sensitive: true,
  invalidates: [],
  routing: {
    "pure.chat.parseSend": { validation: "toast", unauthorized: "toast" },
    "db.chat.openSend": { unauthorized: "toast", not_found: "toast", validation: "toast", rate_limited: "toast", conflict: "toast" },
    "pure.chat.finalInput": { validation: "toast" },
    "db.chat.saveReply": { unauthorized: "toast", conflict: "toast" },
    "*": "abort",
  },
});
