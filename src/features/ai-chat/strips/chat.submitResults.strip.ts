import { defineStrip } from "../../../lib/strip.ts";
import { replyChat } from "../steps/api/chat.reply.ts";
import { summarizeChat } from "../steps/api/chat.summarize.ts";
import { openSubmit } from "../steps/db/chat.openSubmit.ts";
import { saveReply } from "../steps/db/chat.saveReply.ts";
import { saveSummary } from "../steps/db/chat.saveSummary.ts";
import { finalInput } from "../steps/pure/chat.finalInput.ts";
import { parseSubmit } from "../steps/pure/chat.parseSubmit.ts";
import { planChat } from "../steps/pure/chat.plan.ts";

/**
 * chat.submitResults: the app returns the results of the tool calls the model asked for, and gets the next reply.
 *
 * Trigger:     `POST /api/v1/chat/conversations/{id}/results`, or an app's own code. Input
 *              `{ principal, conversationId, results, inputLimit? }`. Each result is `{ callId, name, result, isError? }`.
 * End states:  success   -> `{ text, pending, model, usage }`, as for chat.send. `pending` may hold more calls: the app
 *                           runs them and submits again, up to 5 rounds after one user message.
 *              user error -> `not_found` (missing and foreign conversations answer the same), no action waiting, results
 *                            that do not match the waiting calls exactly, a result that is not JSON data or is over 50 KB,
 *                            a 6th round, a bad input limit, the daily cap (`rate_limited`), a send at the same time
 *                            (`conflict`, retry), or not signed in. Nothing is stored for any of these.
 *              internal   -> the model's error with its kind and retry flag. The tool message stays stored.
 * Side effects: the tool row, a summary row when one is made, and the assistant row. The conversation's update time.
 * Sensitive:   no tool input, tool result or message text is logged or put in an error.
 * The feature runs no tool. The app runs each pending call through its own tool strip and `runToolCall` before it submits.
 */
export const chatSubmitResults = defineStrip({
  name: "chat.submitResults",
  budget: { reads: ["conversations", "chat_messages"], writes: ["conversations", "chat_messages"], storage: [] },
  steps: [parseSubmit, openSubmit, planChat, summarizeChat, saveSummary, finalInput, replyChat, saveReply],
  sensitive: true,
  invalidates: [],
  routing: {
    "pure.chat.parseSubmit": { validation: "toast", unauthorized: "toast" },
    "db.chat.openSubmit": { unauthorized: "toast", not_found: "toast", validation: "toast", rate_limited: "toast", conflict: "toast" },
    "pure.chat.finalInput": { validation: "toast" },
    "db.chat.saveReply": { unauthorized: "toast", conflict: "toast" },
    "*": "abort",
  },
});
