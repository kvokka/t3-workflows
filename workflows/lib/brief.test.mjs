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
