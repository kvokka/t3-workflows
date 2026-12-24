// Replay a paused agent with journalled paths after the container loses its temporary files.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { replay } from "../support/runtime.mjs";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";

const { dir: home, cleanup } = sandbox("brief");
after(cleanup);
const tmp = process.env.TMPDIR = join(home, "tmp");
const { attempt, loopBriefs } = await import("../../workflows/src/sessions/brief.mjs");
const { default: program } = await import("../../workflows/program.mjs");
const { handoff } = await import("../../workflows/src/loop/history.mjs");
const { tooLarge } = await import("../../workflows/src/sessions/persist.mjs");

test("a paused agent is replayed with the journalled paths after the container lost its temporary files", async () => {
  mkdirSync(tmp);
  const history = replay();
  const rules = "rule ".repeat(30_000);
  const original = "brief ".repeat(25_000);
  const run = () => history.run(Effect.gen(function* () {
    const compact = yield* loopBriefs("run")(original, (text) => text, rules);
    return yield* attempt("run", "code/task", { brief: compact + original });
  }));
  let paused = true;
  let paths;
  T3.agent = history.agent((_, { brief }) => {
    if (paused) throw new Error("paused");
    const path = /in `([^`]+)`/.exec(brief)[1];
    const full = readFileSync(path, "utf8");
    assert.ok(full.endsWith(original));
    const snapshot = /at `([^`]+)`/.exec(full)[1];
    assert.equal(readFileSync(snapshot, "utf8"), rules);
    paths = [path, snapshot];
    for (const file of paths) assert.equal(statSync(file).mode & 0o777, 0o400);
    return { outcome: "done", value: "read" };
  });
  await assert.rejects(run(), /paused/);
  rmSync(tmp, { recursive: true });
  mkdirSync(tmp);
  paused = false;
  await run();
  assert.equal(statSync(join(home, ".t3/workflow-files/run")).mode & 0o777, 0o700);
  await program.onEnd({}, { id: "run", outcome: "completed" }).run();
  assert.ok(paths.every((file) => !existsSync(file)));
});

test("a coder is handed the last review and the last report, a reviewer every report since that review", () => {
  const history = [
    "### Round 1, coder: done\nr1",
    "### Round 1, review: 8/10, continue\nfix x",
    "### Round 2, coder: ci\nr2",
    "### Round 3, coder: done\nr3",
  ];
  assert.equal(handoff(history), [history[1], history[3]].join("\n\n"));
  assert.equal(handoff(history, undefined, true), history.slice(1).join("\n\n"));
  assert.equal(handoff(history.slice(0, 2)), history[1]);
  assert.equal(handoff([]), "(none yet)");
});

test("only a message over the length T3 accepts is too large", () => {
  assert.ok(tooLarge("the agent could not be started: Could not start the thread: Message exceeds 120,000 characters after expanding quotes (it has 120,446). Shorten it and try again."));
  assert.ok(!tooLarge("the agent timed out"));
  assert.ok(!tooLarge(undefined));
});
