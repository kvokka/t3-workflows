// The looks of a run at T3's own runs and threads, while its server doesn't answer for a moment.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { commands, refused } from "../support/runtime.mjs";

const { startedSessions } = await import("../../workflows/src/engine/executions.mjs");
const { lastWordOf, showRun } = await import("../../workflows/src/runs/runs.mjs");
const { persist } = await import("../../workflows/src/sessions/persist.mjs");
afterEach(() => { commands.on = null; });

test("a look at a run or a thread goes out again after a short fault of T3, and a lasting one is named", async () => {
  const run = { run: { runId: "r", workflow: "epic", status: "running", endedAt: null }, steps: ["coder-1/checkout", "coder-1"].map((name) => ({ name, kind: "step", status: "completed" })) };
  const thread = { thread: { threadId: "r", status: "completed", activeRunId: null, updatedAt: "2025-01-01T00:00:00.000Z" } };
  for (const [look, answer, expected, lasting] of [
    [() => startedSessions("r").run(), run, ["coder-1"], /ECONNREFUSED/],
    [() => showRun("r").run().then((shown) => shown.run.status), run, "running", /ECONNREFUSED/],
    [() => lastWordOf("r").run(), thread, thread.thread.updatedAt, /Agent stop unconfirmed/],
  ]) for (const [faults, calls] of [[2, 3], [9, 3]]) {
    let asked = 0;
    commands.on = (file) => file !== "t3" ? undefined : ++asked <= faults ? refused("fetch failed: connect ECONNREFUSED 127.0.0.1:3773") : answer;
    if (faults < 3) assert.deepEqual(await look(), expected);
    else await assert.rejects(look(), lasting);
    assert.equal(asked, calls);
  }
});

test("a session that was cut short starts again without a question, also where T3 can't show its thread at first", async () => {
  let faults = 2;
  const thread = { threadId: "w", status: "failed", activeRunId: null, updatedAt: "2025-01-01T00:00:00.000Z" };
  commands.on = (file, args) => file !== "t3" || args[0] !== "thread" ? undefined : faults-- > 0 ? refused("fetch failed: connect ECONNREFUSED 127.0.0.1:3773") : { thread, messages: [] };
  T3.ask = () => assert.fail("the owner is asked");
  const tried = [];
  const start = (name) => Effect.sync(() => tried.push(name) > 1 ? { outcome: "done", value: "done" }
    : { outcome: "failed", reason: "the agent's turn was cut short: the server went away", thread: { threadId: "w" } });
  const { value } = await persist("coder-1", start, { runId: "r", cwd: "/", where: "", who: "" }).run();
  assert.deepEqual([tried, value], [["coder-1", "coder-1-again"], "done"]);
});
