// Replay a paused agent with journalled paths after the container loses its temporary files.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replay } from "./test-runtime.mjs";

const home = process.env.HOME = mkdtempSync(join(tmpdir(), "brief-"));
const tmp = process.env.TMPDIR = join(home, "tmp");
const { attempt, loopBriefs } = await import("./brief.mjs");
const { default: program } = await import("../program.mjs");
try {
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
} finally {
  rmSync(home, { recursive: true, force: true });
}

const { handoff } = await import("./review-loop-history.mjs");
const { tooLarge } = await import("./persist.mjs");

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

assert.ok(tooLarge("the agent could not be started: Could not start the thread: Message exceeds 120,000 characters after expanding quotes (it has 120,446). Shorten it and try again."));
assert.ok(!tooLarge("the agent timed out"));
assert.ok(!tooLarge(undefined));
