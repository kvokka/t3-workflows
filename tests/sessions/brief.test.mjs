// The message a session starts with: its header, its length, and the file that stands in for a long one. Also what of
// the history a brief hands on.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { commands, replay } from "../support/runtime.mjs";

const { dir: home, cleanup } = sandbox("brief");
after(cleanup);
const tmp = process.env.TMPDIR = join(home, "tmp");
mkdirSync(tmp);
const { attempt, shortened } = await import("../../workflows/src/sessions/brief.mjs");
const { default: program } = await import("../../workflows/program.mjs");
const { handoff } = await import("../../workflows/src/loop/history.mjs");
const { tooLarge } = await import("../../workflows/src/sessions/persist.mjs");

const MOST = 120_000; // the characters T3 takes in a message
const refs = "/home/me/refs/api.toml";
// What T3 is asked for when a session is started with `options` in a run of its own.
let runs = 0;
const asked = async (options, name = "coder-1") => {
  const calls = [];
  const history = replay();
  T3.agent = history.agent((_, given) => {
    calls.push(given);
    return { outcome: "done", value: "done", thread: { threadId: "writer" } };
  });
  const result = await history.run(attempt(`run-${++runs}`, name, options)).catch((error) => ({ error: error.message }));
  assert.ok(calls.length < 2);
  return { given: calls[0], result, steps: [...history.journal.keys()] };
};
const fileIn = (brief) => /in `([^`]+)`/.exec(brief)[1];

test("a new session starts with its preset and the revisions it works with, and T3 gets neither as an option", async () => {
  for (const [options, brief] of [
    [{ preset: "coder", refs }, `[EP: coder]\n[EP refs: ${refs}]\nPaint it.`],
    [{ preset: "utility", refs: undefined }, "[EP: utility]\nPaint it."],
  ]) {
    const { given } = await asked({ ...options, brief: "Paint it.", timeout: "1 hour" });
    assert.deepEqual(given, { brief, timeout: "1 hour" });
  }
});

test("a thread that goes on gets the next instruction alone", async () => {
  const thread = { threadId: "writer" };
  assert.deepEqual((await asked({ thread, refs, brief: "Correct it." })).given, { thread, brief: "Correct it." });
});

test("a new session without a preset is refused, and so is a preset for a thread that goes on", async () => {
  for (const options of [{}, { refs }, { thread: { threadId: "writer" }, preset: "coder" }]) {
    const { given, result } = await asked({ ...options, brief: "Paint it." });
    assert.equal(given, undefined);
    assert.match(result.error, /coder-1 needs a preset for a new session or a thread to go on in/);
  }
});

test("no message exceeds what T3 takes with its header, and a brief that does not fit goes to a private file behind the same header", async () => {
  const header = `[EP: coder]\n[EP refs: ${refs}]\n`;
  for (const length of [100_000, 118_000, 118_001, MOST - header.length, MOST, MOST + 1, 500_000]) {
    const brief = "b".repeat(length);
    for (const options of [{ preset: "coder", refs }, { thread: { threadId: "writer" } }]) {
      const { given } = await asked({ ...options, brief }, "code/task");
      const start = options.preset ? header : "";
      assert.ok(given.brief.length <= MOST, `${length}: ${given.brief.length}`);
      assert.ok(given.brief.startsWith(start));
      if (given.brief === start + brief) continue;
      assert.ok(length > 100_000, `${length} fits`);
      const rest = given.brief.slice(start.length);
      assert.match(rest, /^Read the complete instructions and evidence in `/);
      assert.equal(readFileSync(fileIn(rest), "utf8"), brief);
      assert.equal(statSync(fileIn(rest)).mode & 0o777, 0o400);
    }
  }
});

test("a brief that is too long is shortened only if that makes it fit, else the whole one goes to the session's file", async () => {
  const long = "log ".repeat(40_000);
  assert.equal(shortened("short", () => assert.fail("nothing to shorten")), "short");
  assert.equal(shortened(long, () => "tail"), "tail");
  const brief = shortened(long, () => long.slice(4));
  assert.equal(brief, long);
  const { given } = await asked({ preset: "coder", brief });
  assert.equal(readFileSync(fileIn(given.brief), "utf8"), long);
});

test("a session that writes counts as done only once its thread is idle, background tasks included", async (t) => {
  t.after(() => { delete commands.threads.writer; });
  const options = { preset: "coder", brief: "Paint it." };
  commands.threads.writer = { threadId: "writer", status: "completed", activeRunId: null, pendingBackgroundTasks: [{ taskId: "saving" }] };
  assert.match((await asked({ ...options, writes: true })).result.error, /Agent stop unconfirmed.*writer/);
  assert.equal((await asked(options)).result.outcome, "done");
  delete commands.threads.writer.pendingBackgroundTasks;
  const { given, result, steps } = await asked({ ...options, writes: true });
  assert.equal(result.outcome, "done");
  assert.equal(given.writes, undefined);
  assert.deepEqual(steps, ["coder-1", "coder-1/idle"]);
});

test("a paused session is replayed with the same file after the container lost its temporary files, and the end of the run removes it", async () => {
  const history = replay();
  const brief = "brief ".repeat(25_000);
  const run = () => history.run(attempt("paused", "code/task", { preset: "coder", brief }));
  let paused = true;
  const paths = [];
  T3.agent = history.agent((_, given) => {
    paths.push(fileIn(given.brief));
    if (paused) throw new Error("paused");
    assert.equal(readFileSync(paths.at(-1), "utf8"), brief);
    return { outcome: "done", value: "read" };
  });
  await assert.rejects(run(), /paused/);
  rmSync(tmp, { recursive: true });
  mkdirSync(tmp);
  paused = false;
  await run();
  assert.equal(paths.length, 2);
  assert.equal(paths[0], paths[1]);
  assert.equal(statSync(join(home, ".t3/workflow-files/paused")).mode & 0o777, 0o700);
  await program.onEnd({}, { id: "paused", outcome: "completed" }).run();
  assert.equal(existsSync(paths[0]), false);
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
