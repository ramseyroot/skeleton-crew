// runToolLoop (llm-media requirement 9.7, design "Tool loop"). Lets the model use tools and continue:
// ask the model, run each tool call it asks for through `runToolCall`, send the results back, and repeat, up to
// `maxRounds` rounds. The loop keeps no history: it returns the new messages and the app stores them.
//
// A call that needs a person's confirmation stops the loop. No call of that round runs. The loop returns the reply,
// the new messages and the pending calls. The app asks the person, then calls the loop again with the stored messages
// (the last one is the assistant message that holds the calls) and the confirmed call ids. The loop then runs those
// calls without asking the model again.
//
// This file imports no step and no adapter. `run` is the step the strip lists for a tool, bound to the strip's principal.

import { err, makeError } from "./result.ts";
import type { Result } from "./result.ts";
import { runToolCall } from "./tool-call.ts";
import type { ToolCallWhere } from "./tool-call.ts";
import { assistantMessage, toolResult } from "../ports/llm.ts";
import type { Llm, LlmReply, Message, Tool, ToolCall } from "../ports/llm.ts";

export const DEFAULT_MAX_TOOL_ROUNDS = 5;

export type RunToolLoopArgs = {
  llm: Llm;
  input: { system?: string; maxOutputTokens: number; timeoutMs?: number; messages: Message[]; tools: Tool[] };
  /** The tool names this strip may run. Offering a tool does not allow it. */
  allowed: readonly string[];
  /** Ids of calls a person has confirmed. */
  confirmedIds?: readonly string[];
  /** Runs one tool call with its checked input. The strip passes the step for that tool, bound to its own principal. */
  run: (call: ToolCall) => Promise<Result<unknown>>;
  where: ToolCallWhere;
  maxRounds?: number;
};

export type ToolLoopOutput = {
  /** The last reply from the model. Empty `toolCalls` means the loop is finished. */
  reply: LlmReply;
  /** The messages added by this call: assistant messages and tool messages, in order. The app stores them. */
  newMessages: Message[];
  /** Calls that need a person's confirmation. When not empty, nothing of that round ran. */
  pending: ToolCall[];
};

export async function runToolLoop(args: RunToolLoopArgs): Promise<Result<ToolLoopOutput>> {
  const { llm, input, allowed, run, where } = args;
  const confirmedIds = args.confirmedIds ?? [];
  const maxRounds = args.maxRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  const messages: Message[] = [...input.messages];
  const newMessages: Message[] = [];
  const push = (m: Message): void => {
    messages.push(m);
    newMessages.push(m);
  };

  const last = messages[messages.length - 1];
  // Resuming after a confirmation: the last message holds the calls to run, so the model is not asked again first.
  let resumeCalls: ToolCall[] | null = last?.role === "assistant" && (last.toolCalls?.length ?? 0) > 0 ? (last.toolCalls ?? []) : null;
  let reply: LlmReply | null = null;

  for (let round = 1; round <= maxRounds; round++) {
    let calls: ToolCall[];
    if (resumeCalls) {
      calls = resumeCalls;
      resumeCalls = null;
      reply ??= { text: "", toolCalls: calls, model: "", usage: { inputTokens: 0, outputTokens: 0, droppedToolCalls: 0 } };
    } else {
      const asked = await llm.complete({
        ...(input.system !== undefined ? { system: input.system } : {}),
        maxOutputTokens: input.maxOutputTokens,
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        messages: [...messages],
        tools: input.tools,
      });
      if (!asked.ok) return asked;
      reply = asked.value;
      push(assistantMessage(reply));
      if (reply.toolCalls.length === 0) return { ok: true, value: { reply, newMessages, pending: [] } };
      calls = reply.toolCalls;
    }

    const pending = calls.filter((c) => input.tools.find((t) => t.name === c.name)?.confirm === true && !confirmedIds.includes(c.id));
    if (pending.length > 0) return { ok: true, value: { reply, newMessages, pending } };

    const results = [];
    for (const call of calls) {
      const outcome = await runToolCall({
        tools: input.tools,
        allowed,
        call,
        confirmed: confirmedIds.includes(call.id),
        run: (checked) => run({ ...call, input: checked }),
        where,
      });
      results.push(toolResult(call, outcome));
    }
    push({ role: "tool", results });
  }
  return err(makeError("validation", where.step, where.stripId, `the model kept asking for tools after ${maxRounds} rounds`));
}
