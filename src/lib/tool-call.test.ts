import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { defineTool } from "../ports/llm.ts";
import { err, makeError, ok } from "./result.ts";
import { runToolCall } from "./tool-call.ts";

const where = { step: "api.test.run", stripId: "test.strip" };
const lookUp = defineTool({ name: "look_up", description: "Reads.", inputSchema: z.object({ q: z.string() }), readOnly: true });
const sendEmail = defineTool({ name: "send_email", description: "Sends.", inputSchema: z.object({ to: z.string() }) });
const tools = [lookUp, sendEmail];

function recorder() {
  const seen: unknown[] = [];
  return { seen, run: async (input: unknown) => (seen.push(input), ok({ done: true })) };
}

test("runToolCall runs an allowed read-only tool with a valid input, and passes the checked input to run", async () => {
  const r = recorder();
  const out = await runToolCall({ tools, allowed: ["look_up"], call: { id: "c1", name: "look_up", input: { q: "rice", extra: "dropped" } }, confirmed: false, run: r.run, where });
  assert.deepEqual(out.ok && out.value, { done: true });
  assert.deepEqual(r.seen, [{ q: "rice" }]);
});

test("runToolCall refuses a tool that was not offered, and runs nothing", async () => {
  const r = recorder();
  const out = await runToolCall({ tools, allowed: ["delete_all"], call: { id: "c1", name: "delete_all", input: {} }, confirmed: true, run: r.run, where });
  assert.equal(!out.ok && out.error.kind, "validation");
  assert.equal(r.seen.length, 0);
});

test("runToolCall refuses an offered tool that is not on the allowed list", async () => {
  const r = recorder();
  const out = await runToolCall({ tools, allowed: ["look_up"], call: { id: "c1", name: "send_email", input: { to: "a@example.com" } }, confirmed: true, run: r.run, where });
  assert.equal(!out.ok && out.error.kind, "forbidden");
  assert.equal(r.seen.length, 0);
});

test("runToolCall refuses an input that fails the schema, and the error holds no input value", async () => {
  const r = recorder();
  const out = await runToolCall({ tools, allowed: ["look_up"], call: { id: "c1", name: "look_up", input: { q: 42, secret: "PRIVATE-VALUE" } }, confirmed: false, run: r.run, where });
  assert.equal(!out.ok && out.error.kind, "validation");
  assert.doesNotMatch(!out.ok ? out.error.message : "", /PRIVATE-VALUE|42/);
  assert.equal(r.seen.length, 0);
});

test("runToolCall refuses a tool that needs confirmation until a person confirms", async () => {
  const r = recorder();
  const call = { id: "c1", name: "send_email", input: { to: "a@example.com" } };
  const no = await runToolCall({ tools, allowed: ["send_email"], call, confirmed: false, run: r.run, where });
  assert.equal(!no.ok && no.error.kind, "forbidden");
  assert.doesNotMatch(!no.ok ? no.error.message : "", /a@example\.com/);
  assert.equal(r.seen.length, 0);
  const yes = await runToolCall({ tools, allowed: ["send_email"], call, confirmed: true, run: r.run, where });
  assert.equal(yes.ok, true);
  assert.deepEqual(r.seen, [{ to: "a@example.com" }]);
});

test("runToolCall returns the error of run unchanged, and carries the step and strip in its own errors", async () => {
  const failing = async () => err(makeError("upstream", "db.x.y", "s.s", "the step failed"));
  const out = await runToolCall({ tools, allowed: ["look_up"], call: { id: "c1", name: "look_up", input: { q: "a" } }, confirmed: false, run: failing, where });
  assert.deepEqual(!out.ok && [out.error.kind, out.error.step], ["upstream", "db.x.y"]);
  const refused = await runToolCall({ tools, allowed: [], call: { id: "c1", name: "look_up", input: { q: "a" } }, confirmed: false, run: failing, where });
  assert.deepEqual(!refused.ok && [refused.error.step, refused.error.stripId], [where.step, where.stripId]);
});
