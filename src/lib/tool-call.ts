// runToolCall (llm-text requirement 4, design "runToolCall"). The one way a strip runs a tool call the model asked for.
// A tool call is data. It runs only when every check passes, in this order:
//   1. the tool is one the strip offered (`tools`),
//   2. its name is on the strip's allowed list (`allowed`),
//   3. the input passes the tool's input schema,
//   4. when the tool needs confirmation (`confirm`), a person has confirmed it (`confirmed`).
// Then `run(input)` is called. `run` is a step the strip lists, so that step's own permissions and budget still apply.
// It is a closure made by the strip, so it already holds the strip's principal: a call never runs for another user.
// This file imports no step and no adapter. An error never holds the input values or any reply text.

import { err, makeError } from "./result.ts";
import type { Result } from "./result.ts";
import type { Tool, ToolCall } from "../ports/llm.ts";

export type ToolCallWhere = { step: string; stripId: string };

export type RunToolCallArgs = {
  /** The tools that were offered to the model. */
  tools: readonly Tool[];
  /** The names this strip may run. Offering a tool does not allow it. */
  allowed: readonly string[];
  call: ToolCall;
  /** True only when a person has said yes to this exact call. */
  confirmed: boolean;
  /** Runs the tool. The strip passes the step for this tool, bound to its own principal. */
  run: (input: unknown) => Promise<Result<unknown>>;
  where: ToolCallWhere;
};

export async function runToolCall(args: RunToolCallArgs): Promise<Result<unknown>> {
  const { tools, allowed, call, confirmed, run, where } = args;
  const fail = (kind: "validation" | "forbidden", message: string): Result<never> => err(makeError(kind, where.step, where.stripId, message));

  const tool = tools.find((t) => t.name === call.name);
  if (!tool) return fail("validation", `tool call for "${call.name}", which was not offered`);
  if (!allowed.includes(tool.name)) return fail("forbidden", `tool "${tool.name}" is not on this strip's allowed list`);
  const checked = tool.inputSchema.safeParse(call.input);
  if (!checked.success) return fail("validation", `the input for tool "${tool.name}" does not match its schema`);
  if (tool.confirm && confirmed !== true) return fail("forbidden", `tool "${tool.name}" needs a person's confirmation first`);
  return run(checked.data);
}
