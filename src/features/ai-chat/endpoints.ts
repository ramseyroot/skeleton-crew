// The API routes of the ai-chat feature. Each route stub in `src/app/api/v1/chat/` hands one of these to the pipeline
// (`handleApi`), which does the sign-in (a session or an API key), the limits and the metering, and maps an error kind to its
// HTTP status. These endpoints read the path, the query and the JSON body, and nothing else. In particular, an HTTP caller
// cannot change the settings: only the app's own code can pass `settings` to a strip.

import type { Endpoint } from "../../lib/http.ts";
import type { Principal } from "../../lib/principal.ts";
import { chatDelete } from "./strips/chat.delete.strip.ts";
import { chatHistory } from "./strips/chat.history.strip.ts";
import { chatList } from "./strips/chat.list.strip.ts";
import { chatSend } from "./strips/chat.send.strip.ts";
import { chatStart } from "./strips/chat.start.strip.ts";
import { chatSubmitResults } from "./strips/chat.submitResults.strip.ts";

/** Keeps the types of the strip, so each endpoint is checked against its strip's input. */
function defineEndpoint<I, O>(endpoint: Endpoint<I, O>): Endpoint<I, O> {
  return endpoint;
}

/** The id in `/conversations/{id}...`. Throws when there is none: the pipeline answers `validation`. */
function conversationIdOf(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter((p) => p !== "");
  const at = parts.indexOf("conversations");
  const id = at < 0 ? undefined : parts[at + 1];
  if (id === undefined || id === "") throw new Error("no conversation id in the path");
  return decodeURIComponent(id);
}

/** The JSON body as an object. An empty body is `{}`. Anything else that is not an object throws. */
async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.trim() === "") return {};
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("the body is not an object");
  return parsed as Record<string, unknown>;
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number") throw new Error("not a number");
  return value;
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error("not a text");
  return value;
}

/** `limit` and `cursor` from the query. A `limit` that is not a number becomes NaN, which the strip refuses. */
function pageOf(request: Request): { cursor?: string; limit?: number; summaries: boolean } {
  const q = new URL(request.url).searchParams;
  const limit = q.get("limit");
  const cursor = q.get("cursor");
  return {
    ...(cursor === null ? {} : { cursor }),
    ...(limit === null ? {} : { limit: Number(limit) }),
    summaries: q.get("summaries") === "1" || q.get("summaries") === "true",
  };
}

/** `POST /api/v1/chat/conversations`, body `{ title? }`. Answers 201 with `{ id }`. */
export const startEndpoint = defineEndpoint({
  name: "chat.start",
  auth: "either",
  status: 201,
  input: async (request: Request, principal: Principal) => {
    const body = await bodyOf(request);
    return { principal, title: optionalString(body.title) };
  },
  strip: chatStart,
});

/** `GET /api/v1/chat/conversations?cursor&limit`. */
export const listEndpoint = defineEndpoint({
  name: "chat.list",
  auth: "either",
  input: (request: Request, principal: Principal) => {
    const { cursor, limit } = pageOf(request);
    return { principal, cursor, limit };
  },
  strip: chatList,
});

/** `DELETE /api/v1/chat/conversations/{id}`. */
export const deleteEndpoint = defineEndpoint({
  name: "chat.delete",
  auth: "either",
  input: (request: Request, principal: Principal) => ({ principal, conversationId: conversationIdOf(request) }),
  strip: chatDelete,
});

/** `GET /api/v1/chat/conversations/{id}/messages?cursor&limit&summaries=1`. */
export const historyEndpoint = defineEndpoint({
  name: "chat.history",
  auth: "either",
  input: (request: Request, principal: Principal) => ({ principal, conversationId: conversationIdOf(request), ...pageOf(request) }),
  strip: chatHistory,
});

/** `POST /api/v1/chat/conversations/{id}/messages`, body `{ text, inputLimit? }`. */
export const sendEndpoint = defineEndpoint({
  name: "chat.send",
  auth: "either",
  input: async (request: Request, principal: Principal) => {
    const body = await bodyOf(request);
    if (typeof body.text !== "string") throw new Error("text is missing");
    return { principal, conversationId: conversationIdOf(request), text: body.text, inputLimit: optionalNumber(body.inputLimit) };
  },
  strip: chatSend,
});

/** `POST /api/v1/chat/conversations/{id}/results`, body `{ results: [{ callId, name, result, isError? }], inputLimit? }`. */
export const submitResultsEndpoint = defineEndpoint({
  name: "chat.submitResults",
  auth: "either",
  input: async (request: Request, principal: Principal) => {
    const body = await bodyOf(request);
    if (!Array.isArray(body.results)) throw new Error("results are missing");
    return { principal, conversationId: conversationIdOf(request), results: body.results, inputLimit: optionalNumber(body.inputLimit) };
  },
  strip: chatSubmitResults,
});
