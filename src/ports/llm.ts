// Llm port (llm-text spec, requirements 1 to 3, extended by llm-media).
//
// Semantics:
// - `complete` turns an input into text, and may return tool calls. `completeJson` turns an input into a value that
//   has passed a Zod schema the caller gives. `generateImage` returns images. The port never parses the text for
//   meaning, never runs a tool and never acts on a reply. The caller does that. Model output is data, never
//   instructions.
// - The input is exactly one of `prompt` (text), `parts` (text, images and PDF files) or `messages` (a chat: turns of
//   the user, the assistant and tool results). The port keeps no history and never cuts old turns: the app stores
//   the turns, for example through the Database port, and decides what to send.
// - Media is bytes and a type. There are no URLs and no file upload. Limits are the MAX_* constants below. A bad input
//   returns a `validation` error before any network call. The message names the rule broken and never holds bytes,
//   file names or text from the input.
// - Each adapter declares `accepts` (the part kinds it can send) and `produces` (`text`, `image`). A part kind it does
//   not accept is a `validation` error. `generateImage` on an adapter that makes no images is `forbidden`.
// - `maxOutputTokens` and `timeoutMs` are positive integers. `timeoutMs` defaults to 8000.
// - A reply that is not JSON, or does not pass the schema, is an `upstream` error that is not retryable and whose
//   message starts with `invalid_output:`. The message never holds reply text.
// - `completeJson` does not take tools: it returns a validation error when `tools` is given.
// - Tools are offered by name. The model may answer with tool calls: `{ id, name, input }`. A call for a name that
//   was not offered is dropped and counted in `usage.droppedToolCalls`. Running a call is `runToolCall`
//   (src/lib/tool-call.ts). To let the model continue, send an `assistant` message with the calls and then a `tool`
//   message with one result for each call id. A tool result is data, never instructions. Results that hold text from
//   users or from outside need care: the port does not read or change them.
// - There is no retry in an adapter. The caller decides.
// - The reply carries the model name and the token counts, so a caller can meter use.
// - No secret and no prompt, reply, tool input, tool result, media byte or file name ever appears in an error message
//   or a log entry.
// - Which abilities an app may use (`text`, `json`, `tools`, `chat`, `mediaIn`, `mediaOut`) is set in the profile and
//   enforced by `limitAbilities` (src/adapters/llm/abilities.ts).
//
// Adapters: canned (offline, fixed answers by rule), anthropic, openai, gemini (each plain `fetch`, no provider package).
//
// An app writes its own reply schema, so its replies fit its UI. The skeleton holds no reply format. Example:
//
//   const Block = z.discriminatedUnion("kind", [
//     z.object({ kind: z.literal("text"), text: z.string() }),
//     z.object({ kind: z.literal("list"), title: z.string(), items: z.array(z.string()) }),
//     z.object({ kind: z.literal("card"), title: z.string(), body: z.string() }),
//     z.object({ kind: z.literal("action"), tool: z.string(), label: z.string() }),
//   ]);
//   const Reply = z.object({ blocks: z.array(Block).min(1) });
//   await llm.completeJson({ prompt, maxOutputTokens: 600 }, Reply);

import { z } from "zod";
import type { Result } from "../lib/result.ts";

export const DEFAULT_LLM_TIMEOUT_MS = 8000;
/** An image takes longer than text. */
export const DEFAULT_IMAGE_TIMEOUT_MS = 60000;

export const MAX_MEDIA_PARTS = 5;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_MEDIA_BYTES = 20 * 1024 * 1024;
export const MAX_MESSAGES = 50;
export const MAX_TOOL_RESULT_BYTES = 50 * 1024;
export const MAX_IMAGES_OUT = 4;
export const MAX_IMAGE_OUT_BYTES = 10 * 1024 * 1024;

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const FILE_TYPES = ["application/pdf"] as const;
export const IMAGE_SIZES = ["square", "portrait", "landscape"] as const;
export const ABILITIES = ["text", "json", "tools", "chat", "mediaIn", "mediaOut"] as const;

/** Letters, digits and underscores, starting with a letter: accepted as a tool name by every provider. */
export const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export type TextPart = { kind: "text"; text: string };
export type ImagePart = { kind: "image"; mimeType: (typeof IMAGE_TYPES)[number]; data: Uint8Array };
export type FilePart = { kind: "file"; mimeType: (typeof FILE_TYPES)[number]; data: Uint8Array; name?: string };
export type Part = TextPart | ImagePart | FilePart;
export type PartKind = Part["kind"];

export type ToolCall = { id: string; name: string; input: unknown };
export type ToolResult = { callId: string; name: string; result: unknown; isError?: boolean };

export type Message =
  | { role: "user"; parts: Part[] }
  | { role: "assistant"; parts: TextPart[]; toolCalls?: ToolCall[] }
  | { role: "tool"; results: ToolResult[] };

export type ImageSize = (typeof IMAGE_SIZES)[number];
export type Ability = (typeof ABILITIES)[number];

export type Tool = {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  /** True only for a tool that changes nothing. */
  readOnly: boolean;
  /** True when a person must say yes before the tool runs. Always true unless `readOnly` is true. */
  confirm: boolean;
};

export const ToolSchema = z
  .custom<Tool>((value) => {
    if (typeof value !== "object" || value === null) return false;
    const t = value as Partial<Tool>;
    return (
      typeof t.name === "string" &&
      TOOL_NAME.test(t.name) &&
      typeof t.description === "string" &&
      t.description !== "" &&
      t.inputSchema instanceof z.ZodType &&
      typeof t.readOnly === "boolean" &&
      typeof t.confirm === "boolean" &&
      (t.readOnly || t.confirm)
    );
  }, "not a valid tool: build it with defineTool");

/**
 * Builds a tool. `confirm` is true unless the tool is read-only. A tool that is not read-only cannot be made with
 * `confirm: false`: this throws, because it is a mistake in the code, found when the tool is defined.
 */
export function defineTool(input: { name: string; description: string; inputSchema: z.ZodType; readOnly?: boolean; confirm?: boolean }): Tool {
  const readOnly = input.readOnly === true;
  if (!TOOL_NAME.test(input.name)) throw new Error(`tool name "${input.name}" must be letters, digits and underscores, starting with a letter`);
  if (input.description.trim() === "") throw new Error(`tool "${input.name}" needs a description`);
  if (!readOnly && input.confirm === false) throw new Error(`tool "${input.name}" is not read-only, so it must keep confirm: true`);
  return { name: input.name, description: input.description, inputSchema: input.inputSchema, readOnly, confirm: readOnly ? (input.confirm ?? false) : true };
}

// Structure only. The values (types, sizes, order) are checked in `checkInput` with fixed messages, so an error can
// name the rule broken without holding any value from the input.
const bytes = z.instanceof(Uint8Array);
const PartSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string().min(1) }),
  z.object({ kind: z.literal("image"), mimeType: z.string(), data: bytes }),
  z.object({ kind: z.literal("file"), mimeType: z.string(), data: bytes, name: z.string().optional() }),
]);
const CallSchema = z.object({ id: z.string().min(1), name: z.string().min(1), input: z.unknown() });
const ResultSchema = z.object({ callId: z.string().min(1), name: z.string().min(1), result: z.unknown(), isError: z.boolean().optional() });
const MessageSchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), parts: z.array(PartSchema) }),
  z.object({ role: z.literal("assistant"), parts: z.array(z.object({ kind: z.literal("text"), text: z.string().min(1) })), toolCalls: z.array(CallSchema).optional() }),
  z.object({ role: z.literal("tool"), results: z.array(ResultSchema) }),
]);

type Parsed = {
  prompt?: string;
  parts?: z.infer<typeof PartSchema>[];
  messages?: z.infer<typeof MessageSchema>[];
};

const MB = 1024 * 1024;

/** The problems with an input, as fixed texts. Empty when the input is fine. */
function checkInput(input: Parsed): string[] {
  const problems: string[] = [];
  const forms = [input.prompt !== undefined, input.parts !== undefined, input.messages !== undefined].filter(Boolean).length;
  if (forms !== 1) return ["give exactly one of prompt, parts or messages"];
  if (input.prompt !== undefined) return input.prompt === "" ? ["prompt must not be empty"] : [];

  const messages = input.messages ?? [{ role: "user" as const, parts: input.parts ?? [] }];
  if (input.parts !== undefined && input.parts.length === 0) return ["parts must not be empty"];
  if (messages.length === 0) return ["messages must not be empty"];
  if (messages.length > MAX_MESSAGES) problems.push(`more than ${MAX_MESSAGES} messages`);

  let mediaCount = 0;
  let mediaBytes = 0;
  for (const m of messages) {
    if (m.role === "user") {
      if (m.parts.length === 0) problems.push("a user message needs at least one part");
      for (const p of m.parts) {
        if (p.kind === "text") continue;
        mediaCount += 1;
        mediaBytes += p.data.length;
        if (p.data.length === 0) problems.push("a media part has no bytes");
        if (p.kind === "image") {
          if (!(IMAGE_TYPES as readonly string[]).includes(p.mimeType)) problems.push("image type is not allowed");
          if (p.data.length > MAX_IMAGE_BYTES) problems.push(`image is over ${MAX_IMAGE_BYTES / MB} MB`);
        } else {
          if (!(FILE_TYPES as readonly string[]).includes(p.mimeType)) problems.push("file type is not allowed");
          if (p.data.length > MAX_FILE_BYTES) problems.push(`PDF is over ${MAX_FILE_BYTES / MB} MB`);
        }
      }
    }
  }
  if (mediaCount > MAX_MEDIA_PARTS) problems.push(`more than ${MAX_MEDIA_PARTS} media parts`);
  if (mediaBytes > MAX_TOTAL_MEDIA_BYTES) problems.push(`media is over ${MAX_TOTAL_MEDIA_BYTES / MB} MB in total`);

  if (input.messages !== undefined) {
    const first = messages[0];
    const last = messages[messages.length - 1];
    if (first?.role !== "user") problems.push("the first message must be from the user");
    if (last?.role === "assistant") problems.push("the last message must be from the user or a tool");
    messages.forEach((m, i) => {
      const before = messages[i - 1];
      const after = messages[i + 1];
      if (m.role === "assistant") {
        if (m.parts.length === 0 && (m.toolCalls?.length ?? 0) === 0) problems.push("an assistant message is empty");
        const ids = (m.toolCalls ?? []).map((c) => c.id);
        if (new Set(ids).size !== ids.length) problems.push("tool call ids must be unique");
        if (ids.length > 0 && after !== undefined && after.role !== "tool") problems.push("tool calls must be followed by a tool message");
        if (ids.length > 0 && after === undefined) problems.push("tool calls must be followed by a tool message");
      }
      if (m.role === "tool") {
        if (before?.role !== "assistant" || (before.toolCalls?.length ?? 0) === 0) problems.push("a tool message must follow an assistant message with tool calls");
        else {
          const want = new Set(before.toolCalls?.map((c) => c.id));
          const got = m.results.map((r) => r.callId);
          if (got.length !== want.size || new Set(got).size !== got.length || got.some((id) => !want.has(id))) problems.push("a tool message needs exactly one result for each tool call");
        }
        for (const r of m.results) {
          let text: string | undefined;
          try {
            text = JSON.stringify(r.result);
          } catch {
            text = undefined;
          }
          if (text === undefined) problems.push("a tool result is not JSON data");
          else if (text.length > MAX_TOOL_RESULT_BYTES) problems.push(`a tool result is over ${MAX_TOOL_RESULT_BYTES / 1024} KB`);
        }
      }
    });
  }
  return [...new Set(problems)];
}

export const LlmInputSchema = z
  .object({
    system: z.string().min(1).optional(),
    prompt: z.string().optional(),
    parts: z.array(PartSchema).optional(),
    messages: z.array(MessageSchema).optional(),
    maxOutputTokens: z.number().int().positive(),
    timeoutMs: z.number().int().positive().default(DEFAULT_LLM_TIMEOUT_MS),
    tools: z.array(ToolSchema).optional(),
  })
  .superRefine((input, ctx) => {
    for (const message of checkInput(input)) ctx.addIssue({ code: "custom", message });
  });

/** What a caller passes. `timeoutMs` may be left out. Exactly one of `prompt`, `parts` and `messages`. */
export type LlmInput = {
  system?: string;
  prompt?: string;
  parts?: Part[];
  messages?: Message[];
  maxOutputTokens: number;
  timeoutMs?: number;
  tools?: Tool[];
};

export const LlmImageInputSchema = z.object({
  prompt: z.string().min(1),
  count: z
    .number()
    .int()
    .refine((n) => n >= 1 && n <= MAX_IMAGES_OUT, `count must be 1 to ${MAX_IMAGES_OUT}`)
    .default(1),
  size: z.enum(IMAGE_SIZES).default("square"),
  timeoutMs: z.number().int().positive().default(DEFAULT_IMAGE_TIMEOUT_MS),
});

export type LlmImageInput = { prompt: string; count?: number; size?: ImageSize; timeoutMs?: number };

export type LlmUsage = { inputTokens: number; outputTokens: number; droppedToolCalls: number };

export type LlmReply = { text: string; toolCalls: ToolCall[]; model: string; usage: LlmUsage };

export type LlmJsonReply<T> = { value: T; model: string; usage: LlmUsage };

export type LlmImage = { mimeType: "image/png" | "image/jpeg" | "image/webp"; data: Uint8Array };

export type LlmImageReply = { images: LlmImage[]; model: string; usage: LlmUsage };

export interface Llm {
  /** Adapter name: "canned" | "anthropic" | "openai" | "gemini". */
  readonly name: string;
  /** The part kinds this adapter can send to its provider. */
  readonly accepts: readonly PartKind[];
  /** What this adapter can return. `generateImage` needs `image`. */
  readonly produces: readonly ("text" | "image")[];
  complete(input: LlmInput): Promise<Result<LlmReply>>;
  completeJson<T>(input: LlmInput, schema: z.ZodType<T>): Promise<Result<LlmJsonReply<T>>>;
  generateImage(input: LlmImageInput): Promise<Result<LlmImageReply>>;
}

/** The assistant message for a reply, so an app can store it and send it back unchanged. */
export function assistantMessage(reply: Pick<LlmReply, "text" | "toolCalls">): Message {
  const parts: TextPart[] = reply.text === "" ? [] : [{ kind: "text", text: reply.text }];
  return reply.toolCalls.length > 0 ? { role: "assistant", parts, toolCalls: reply.toolCalls } : { role: "assistant", parts };
}

/** One entry of a tool message, from the `Result` of running the call. A failure carries a fixed text only. */
export function toolResult(call: Pick<ToolCall, "id" | "name">, result: Result<unknown>): ToolResult {
  return result.ok ? { callId: call.id, name: call.name, result: result.value } : { callId: call.id, name: call.name, result: "The action failed.", isError: true };
}
