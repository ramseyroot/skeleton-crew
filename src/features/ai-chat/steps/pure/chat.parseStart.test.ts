import assert from "node:assert/strict";
import { test } from "node:test";
import { makeTestPorts } from "../../testing.ts";
import { parseStart } from "./chat.parseStart.ts";

test("pure.chat.parseStart: trims the title, and a blank or missing title is none", async () => {
  const { ports, principals } = await makeTestPorts();
  const run = (title?: string | null) => parseStart.execute({ principal: principals.ada, title }, { stripId: "s", ports });
  assert.deepEqual(await run("  Trip plan  "), { ok: true, value: { principal: principals.ada, title: "Trip plan" } });
  for (const blank of ["", "   ", null, undefined]) {
    const r = await run(blank);
    assert.equal(r.ok && r.value.title, null, String(blank));
  }
});

test("pure.chat.parseStart: 80 characters are allowed and 81 are not", async () => {
  const { ports, principals } = await makeTestPorts();
  const run = (title: string) => parseStart.execute({ principal: principals.ada, title }, { stripId: "s", ports });
  assert.equal((await run("x".repeat(80))).ok, true);
  const long = await run("x".repeat(81));
  assert.equal(!long.ok && long.error.kind, "validation");
  assert.equal(!long.ok && long.error.audience, "user");
});

test("pure.chat.parseStart: an anonymous caller is unauthorized", async () => {
  const { ports } = await makeTestPorts();
  const r = await parseStart.execute({ principal: { kind: "anonymous", ip: "1.1.1.1" } }, { stripId: "s", ports });
  assert.equal(!r.ok && r.error.kind, "unauthorized");
});
