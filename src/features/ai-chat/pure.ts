// Pure helpers of the ai-chat feature: no I/O, no ports. The steps call them.

import type { ChatMessage as Message } from "./domain.ts";
import { parseMessage, parseSummary } from "./domain.ts";
import type { ChatSettings, StoredRow } from "./domain.ts";
import {
  DAILY_CAP,
  INPUT_LIMIT_TOKENS,
  KEEP_RECENT,
  MAX_ROWS,
  MEMORY,
  SUMMARY_HEADING,
  SUMMARY_TRIGGER,
  SYSTEM_PROMPT,
  WINDOW_SIZE,
} from "./settings.ts";

/** Characters divided by 4, rounded up (ai-chat requirement 11.2). It is a guard, not a count. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function json(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/** The text of one message for estimates: text parts, the name and input of each tool call, and each tool result as JSON text. */
export function messageText(message: Message): string {
  if (message.role === "user") return message.parts.map((p) => (p.kind === "text" ? p.text : "")).join("\n");
  if (message.role === "assistant") {
    const calls = (message.toolCalls ?? []).map((c) => `${c.name} ${json(c.input)}`);
    return [...message.parts.map((p) => p.text), ...calls].join("\n");
  }
  return message.results.map((r) => `${r.name} ${json(r.result)}`).join("\n");
}

/** `<accountId>:<YYYY-MM-DD>` in UTC. */
export function dayKeyOf(accountId: string, nowIso: string): string {
  return `${accountId}:${nowIso.slice(0, 10)}`;
}

const pad = (n: number): string => String(n).padStart(6, "0");

/** The unique place of a message: the order of a conversation. */
export function slotOf(conversationId: string, seq: number): string {
  return `${conversationId}:${pad(seq)}`;
}

/** The unique place of a summary, named by the last message it covers. */
export function summarySlotOf(conversationId: string, coversSeq: number): string {
  return `${conversationId}:s${pad(coversSeq)}`;
}

/** A message with its stored order number. */
export type Entry = { seq: number; message: Message };

/** The messages of a conversation in order, and its latest summary. A row that cannot be read is skipped. */
export function readRows(rows: readonly StoredRow[]): { entries: Entry[]; summary: { text: string; coversSeq: number } | null } {
  const entries: Entry[] = [];
  let summary: { text: string; coversSeq: number } | null = null;
  for (const row of rows) {
    if (row.kind === "summary") {
      const s = parseSummary(row.content);
      if (s !== null && (summary === null || s.coversSeq > summary.coversSeq)) summary = s;
    } else if (row.kind === "message") {
      const message = parseMessage(row.content);
      if (message !== null) entries.push({ seq: row.seq, message });
    }
  }
  entries.sort((a, b) => a.seq - b.seq);
  return { entries, summary };
}

/** The order number the next message takes: the highest stored one plus one. */
export function nextSeq(rows: readonly StoredRow[]): number {
  let top = 0;
  for (const row of rows) if (row.kind === "message" && row.seq > top) top = row.seq;
  return top + 1;
}

/** Steps forward to the first user message, so a cut never starts on a tool result or an assistant turn. */
export function startAtUser<T extends { role: string }>(items: readonly T[]): T[] {
  const first = items.findIndex((m) => m.role === "user");
  return first < 0 ? [] : items.slice(first);
}

/** The last `size` messages, cut to start with a user message. When that leaves nothing, the messages from the last user message. */
export function windowCut(messages: readonly Message[], size: number): Message[] {
  const cut = startAtUser(messages.slice(-size));
  if (cut.length > 0) return cut;
  const last = messages.map((m) => m.role).lastIndexOf("user");
  return last < 0 ? [] : messages.slice(last);
}

/** The system text: the prompt, and a summary under its fixed heading. */
export function buildSystem(summaryText: string | null): string {
  return summaryText === null ? SYSTEM_PROMPT : `${SYSTEM_PROMPT}\n\n${SUMMARY_HEADING}\n${summaryText}`;
}

/** The estimate of a system text and the messages that go with it. */
export function estimateInput(system: string, messages: readonly Message[]): number {
  return estimateTokens(system) + messages.reduce((sum, m) => sum + estimateTokens(messageText(m)), 0);
}

/** The assistant calls of the last stored message that have not been answered yet. Empty when the last message is not an assistant turn with calls. */
export function pendingCalls(entries: readonly Entry[]): { id: string; name: string; input: unknown }[] {
  const last = entries[entries.length - 1];
  if (last === undefined || last.message.role !== "assistant") return [];
  return last.message.toolCalls ?? [];
}

/** The constants of `settings.ts` as one object, with the changes a caller passes. */
export function resolveSettings(change: Partial<ChatSettings> = {}): ChatSettings {
  return {
    memory: MEMORY,
    windowSize: WINDOW_SIZE,
    inputLimit: INPUT_LIMIT_TOKENS,
    summaryTrigger: SUMMARY_TRIGGER,
    keepRecent: KEEP_RECENT,
    dailyCap: DAILY_CAP,
    maxRows: MAX_ROWS,
    ...change,
  };
}

/**
 * The input limit of one call: the lower of the argument and the default. A higher value is ignored. `null` when the
 * argument is not a positive whole number (the caller returns a `validation` error).
 */
export function resolveLimit(argument: number | null | undefined, settings: ChatSettings): number | null {
  if (argument === null || argument === undefined) return settings.inputLimit;
  if (!Number.isInteger(argument) || argument < 1) return null;
  return Math.min(argument, settings.inputLimit);
}

/** Rounds of tool results since the last user message. */
export function toolRounds(entries: readonly Entry[]): number {
  let rounds = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const m = entries[i]?.message;
    if (m === undefined || m.role === "user") break;
    if (m.role === "tool") rounds += 1;
  }
  return rounds;
}
