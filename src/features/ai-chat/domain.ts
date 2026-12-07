// Shared by the ai-chat steps, strips and endpoints. Schemas live here because a step file may export only steps (R09).

import { z } from "zod";
import { err, makeError, ok } from "../../lib/result.ts";
import type { Result } from "../../lib/result.ts";
import type { CollectionDef, DbReader, DbRecord } from "../../ports/database.ts";
import type { Message } from "../../ports/llm.ts";

// ---- stored data ---------------------------------------------------------------------------------------------

/** One chat. `title` is optional. */
export const CONVERSATIONS: CollectionDef = {
  name: "conversations",
  fields: {
    accountId: { type: "string", indexed: true },
    title: { type: "string", optional: true },
  },
};

/**
 * Turns and summaries. `slot` is `<conversationId>:<seq>` for a message and `<conversationId>:s<coversSeq>` for a summary,
 * and it is unique, so two writers at the same time cannot store the same place. `kind` is `message` or `summary`.
 * `content` is the JSON text of the port's `Message`, or `{ text, coversSeq }` for a summary. `dayKey` is
 * `<accountId>:<UTC date>`, so one lookup returns what an account added today.
 */
export const CHAT_MESSAGES: CollectionDef = {
  name: "chat_messages",
  fields: {
    conversationId: { type: "string", indexed: true },
    accountId: { type: "string" },
    seq: { type: "number" },
    slot: { type: "string", unique: true },
    kind: { type: "string" },
    role: { type: "string" },
    content: { type: "string" },
    dayKey: { type: "string", indexed: true },
  },
};

export const collections: CollectionDef[] = [CONVERSATIONS, CHAT_MESSAGES];

// ---- shapes --------------------------------------------------------------------------------------------------

export const PrincipalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), accountId: z.string(), role: z.enum(["user", "admin"]) }),
  z.object({ kind: z.literal("key"), accountId: z.string(), keyId: z.string(), role: z.enum(["user", "admin"]) }),
  z.object({ kind: z.literal("anonymous"), ip: z.string() }),
]);

/** The constants that steer one call. They come from `settings.ts`. A test, or an app that calls a strip itself, may pass a change. */
export const ChatSettingsSchema = z.object({
  memory: z.enum(["window", "summary"]),
  windowSize: z.number().int().positive(),
  inputLimit: z.number().int().positive(),
  summaryTrigger: z.number().positive().max(1),
  keepRecent: z.number().int().positive(),
  dailyCap: z.number().int().positive(),
  maxRows: z.number().int().positive(),
});
export type ChatSettings = z.infer<typeof ChatSettingsSchema>;
export const SettingsOverrideSchema = ChatSettingsSchema.partial();

const ToolCallSchema = z.object({ id: z.string().min(1), name: z.string().min(1), input: z.unknown() });
const ToolResultSchema = z.object({ callId: z.string().min(1), name: z.string().min(1), result: z.unknown(), isError: z.boolean().optional() });
const TextPartSchema = z.object({ kind: z.literal("text"), text: z.string().min(1) });

/** A stored message. It is the port's `Message`, text only: this feature sends no media. */
export const MessageSchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), parts: z.array(TextPartSchema).min(1) }),
  z.object({ role: z.literal("assistant"), parts: z.array(TextPartSchema), toolCalls: z.array(ToolCallSchema).optional() }),
  z.object({ role: z.literal("tool"), results: z.array(ToolResultSchema).min(1) }),
]);

/** A stored row, as the steps pass it on. */
export const StoredRowSchema = z.object({
  id: z.string(),
  seq: z.number(),
  kind: z.string(),
  role: z.string(),
  content: z.string(),
  createdAt: z.string(),
});
export type StoredRow = z.infer<typeof StoredRowSchema>;

/** The text of a summary row, and the order number of the last message it covers. */
export const SummaryContentSchema = z.object({ text: z.string(), coversSeq: z.number() });

// ---- views (what a strip returns) ---------------------------------------------------------------------------

export const ConversationViewSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ConversationView = z.infer<typeof ConversationViewSchema>;

export const MessageViewSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("message"), id: z.string(), seq: z.number(), createdAt: z.string(), message: MessageSchema }),
  z.object({ kind: z.literal("summary"), id: z.string(), coversSeq: z.number(), createdAt: z.string(), text: z.string() }),
]);
export type MessageView = z.infer<typeof MessageViewSchema>;

/** What a send or a submit returns: the reply text, the calls the app must run, and the use of the model. */
export const TurnViewSchema = z.object({
  text: z.string(),
  pending: z.array(ToolCallSchema),
  model: z.string(),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number() }),
});
export type TurnView = z.infer<typeof TurnViewSchema>;

// ---- strip inputs and what the steps pass on -----------------------------------------------------------------

export const StartRequestSchema = z.object({ principal: PrincipalSchema, title: z.string().nullish() });
export const CheckedStartSchema = z.object({ principal: PrincipalSchema, title: z.string().nullable() });
export const StartedSchema = z.object({ id: z.string() });

export const PageRequestSchema = z.object({
  principal: PrincipalSchema,
  conversationId: z.string().nullish(),
  cursor: z.string().nullish(),
  limit: z.number().nullish(),
  summaries: z.boolean().nullish(),
});
export const CheckedPageSchema = z.object({
  principal: PrincipalSchema,
  conversationId: z.string().nullable(),
  cursor: z.string().nullable(),
  limit: z.number(),
  summaries: z.boolean(),
});
export const ConversationPageSchema = z.object({ items: z.array(ConversationViewSchema), nextCursor: z.string().nullable() });
export const MessagePageSchema = z.object({ items: z.array(MessageViewSchema), nextCursor: z.string().nullable() });

export const DeleteRequestSchema = z.object({ principal: PrincipalSchema, conversationId: z.string() });
export const DeletedSchema = z.object({ deleted: z.literal(true) });

export const SendRequestSchema = z.object({
  principal: PrincipalSchema,
  conversationId: z.string(),
  text: z.string(),
  inputLimit: z.number().nullish(),
  settings: SettingsOverrideSchema.optional(),
});
export const CheckedSendSchema = z.object({
  principal: PrincipalSchema,
  conversationId: z.string(),
  text: z.string(),
  limit: z.number(),
  settings: ChatSettingsSchema,
});

export const SubmitRequestSchema = z.object({
  principal: PrincipalSchema,
  conversationId: z.string(),
  results: z.array(ToolResultSchema),
  inputLimit: z.number().nullish(),
  settings: SettingsOverrideSchema.optional(),
});
export const CheckedSubmitSchema = z.object({
  principal: PrincipalSchema,
  conversationId: z.string(),
  results: z.array(ToolResultSchema).min(1),
  limit: z.number(),
  settings: ChatSettingsSchema,
});

/** After the owner check and the caps, and after the new row is stored. `rows` holds every stored row, summaries included. `usedToday` counts the new row. */
export const OpenedSchema = z.object({
  principal: PrincipalSchema,
  conversationId: z.string(),
  limit: z.number(),
  settings: ChatSettingsSchema,
  rows: z.array(StoredRowSchema),
  usedToday: z.number(),
});

/** What a summary is due for: the older messages, the part to keep, and the last stored order number that the summary will cover. */
export const DueSchema = z.object({
  older: z.array(MessageSchema),
  keep: z.array(MessageSchema),
  previousSummary: z.string().nullable(),
  upToSeq: z.number(),
});

export const PlannedSchema = z.object({
  principal: PrincipalSchema,
  conversationId: z.string(),
  limit: z.number(),
  settings: ChatSettingsSchema,
  /** The system text: the prompt, and the stored summary under its heading when there is one. */
  system: z.string(),
  /** The messages that go with `system`. */
  messages: z.array(MessageSchema),
  /** The last messages by count, the fallback when a summary fails. */
  windowMessages: z.array(MessageSchema),
  due: DueSchema.nullable(),
});

export const SummarizedSchema = PlannedSchema.extend({
  summary: z.object({ text: z.string(), upToSeq: z.number() }).nullable(),
  /** The kind of the error that stopped a summary. Never text. */
  failedKind: z.string().nullable(),
});

export const FinalInputSchema = z.object({
  principal: PrincipalSchema,
  conversationId: z.string(),
  system: z.string(),
  messages: z.array(MessageSchema),
});

export const RepliedSchema = z.object({
  principal: PrincipalSchema,
  conversationId: z.string(),
  text: z.string(),
  toolCalls: z.array(ToolCallSchema),
  model: z.string(),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number() }),
});

// ---- the owner check -----------------------------------------------------------------------------------------

type Where = { step: string; stripId: string };

/** The same error for a conversation that is missing and one that belongs to another account, so a stranger learns nothing. */
export function notFound(where: Where): Result<never> {
  return err(
    makeError("not_found", where.step, where.stripId, "conversation not found", {
      audience: "user",
      userMessage: "That conversation was not found.",
    }),
  );
}

/** Reads a conversation and checks that the account owns it. A missing id and a foreign id both answer `not_found`. */
export async function loadOwned(reader: DbReader, accountId: string, conversationId: string, where: Where): Promise<Result<DbRecord>> {
  const found = await reader.get(conversationId);
  if (!found.ok) return err(found.error);
  if (found.value === null || found.value.accountId !== accountId) return notFound(where);
  return ok(found.value);
}

/** Reads the stored rows of a conversation as the steps pass them on. */
export async function loadRows(reader: DbReader, conversationId: string): Promise<Result<StoredRow[]>> {
  const found = await reader.findBy("conversationId", conversationId);
  if (!found.ok) return err(found.error);
  return ok(
    found.value.map((r) => ({
      id: r.id,
      seq: Number(r.seq),
      kind: String(r.kind),
      role: String(r.role),
      content: String(r.content),
      createdAt: r.createdAt,
    })),
  );
}

/** The stored text of a message, back to a `Message`. `null` when it is not one. */
export function parseMessage(content: string): Message | null {
  try {
    const parsed = MessageSchema.safeParse(JSON.parse(content));
    return parsed.success ? (parsed.data as Message) : null;
  } catch {
    return null;
  }
}

/** A summary row's content, back to its parts. `null` when it is not one. */
export function parseSummary(content: string): { text: string; coversSeq: number } | null {
  try {
    const parsed = SummaryContentSchema.safeParse(JSON.parse(content));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
