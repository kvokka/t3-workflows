// Somebody cancels the loop of an epic after any of its steps, and the next loop takes over. It asks nobody about what the first one had left,
// however long the list. It never goes on without a file that has gone since, or with a new one.
import assert from "node:assert/strict";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { wordKey } from "../support/records.mjs";
import { sandbox } from "../support/repos.mjs";
import { commands, git, records, replay } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("cancelled");
after(cleanup);
process.env.TMPDIR = dir;
T3.stop = (reason) => Effect.fail(new Error(`stopped: ${reason}`));
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { inherit } = await import("../../workflows/src/loop/continue.mjs");
const { placeOf } = await import("../../workflows/src/loop/setup.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { step } = T3;

// T3 gives this much of a result, and the list of files here is longer.
const shown = (result) => typeof result === "string" && result.length > 8000 ? `${result.slice(0, 8000)}…` : result;
// The first CI fails and leaves a file, and so does the check that the coder asked for.
const CI = 'test -e tried.done || { : >tried.done; echo red >report; exit 1; }';
const MANY = Array.from({ length: 80 }, (_, i) => `${"long".repeat(40)}-${i}`);
const coders = {
  "coder-1": (at) => ["draft", ...MANY].forEach((file) => writeFileSync(at(file), "work")),
  "coder-2": (at) => { git(at("."), "add", "."); git(at("."), "commit", "-qm", "feat: work"); },
};
const LEFT = { "coder-1/left": "draft", "ci-1": "report", "check-1-1": "seen" };
// Plays a loop to its end. After each step from its setup on, `probe(name, s)` looks at what a next loop would do.
let scenes = 0;
const play = async (probe) => {
  T3.step = step;
  records.clear();
  Object.assign(commands, { on: null, threads: {}, runs: {} });
  const id = `cut${++scenes}`, history = replay(), seen = [];
  const project = repo(`shop-${scenes}`, { files: { "t3.json": JSON.stringify({ scripts: [{ name: "ci", command: CI }] }), ".gitignore": "*.done\n" } });
  const s = { project, at: (file) => join(project, file) };
  T3.agent = history.agent((name) => {
    coders[name]?.(s.at);
    return { outcome: "done", thread: { threadId: name }, value: name.startsWith("reviewer") ? { score: 9, findings: [], review: "good", observations: [] }
      : name === "summary" ? { summary: "done" }
      : { status: "done", report: "done", observations: [], ...(name === "coder-1" && { status: "ci", checks: [{ command: "echo seen >seen", why: "try" }] }) } };
  });
  // What the loop `next` finds when somebody cancels this one now.
  s.next = async () => {
    const [claims, word, threads] = [records.get(`worktrees${project}`), records.get(wordKey(project)), commands.threads];
    commands.runs = { [id]: { run: { runId: id, workflow: "review-loop", status: "cancelled", endedAt: "then" }, steps: [
      ...[...new Set([...history.journal.keys(), ...history.sessions])].map((name) => ({ name, endedAt: history.ended.get(name) ?? null,
        status: history.journal.has(name) ? "completed" : "cancelled", result: shown(history.journal.get(name)), ...(history.sessions.has(name) ? { kind: "agent", threadId: name } : { kind: "step" }) })),
      { name: "onEnd", kind: "step", status: "completed" }] } };
    // Its sessions ended a moment ago, or right now where `s.ended` says nothing else.
    commands.threads = Object.fromEntries([...history.sessions].map((name) => [name, { threadId: name, status: "completed", activeRunId: null, ...(s.ended && { updatedAt: s.ended }) }]));
    try {
      return (await placeOf({ project, parent: { branch: "main", epic: {} } }, await inherit(id).run(), "next").run()).at;
    } finally {
      records.set(`worktrees${project}`, claims);
      records.set(wordKey(project), word);
      Object.assign(commands, { threads, runs: {} });
    }
  };
  let open = false;
  const watch = (go) => (name, ...rest) => Effect.flatMap(go(name, ...rest), (value) => Effect.as(Effect.promise(async () => {
    open ||= name === "setup";
    if (!open || name.includes("/out-")) return;
    seen.push(name);
    await probe(name, s);
  }), value));
  const { try: start } = T3.agent;
  T3.step = Object.assign(watch(step), { try: watch(step.try) });
  T3.agent = { ...T3.agent, try: watch(start) };
  const { disposition } = await history.run(loop.body({ project, task: "Work" }, { id }));
  assert.equal(disposition, "passed");
  for (const name of ["coder-1/checkout", "coder-1", "coder-1/left", "keep-coder-1", "ci-1", "keep-ci-1", "check-1-1", "ready-1", "coder-2", "reviewer-2", "summary", "result"]) assert.ok(seen.includes(name), name);
};

test("a loop that somebody cancels after any of its steps hands its work on without a question", () => play(async (name, { project, next }) => {
  assert.deepEqual(await next(), await tree(project).run(), name);
}));

test("the loop after one that somebody cancelled after any of its steps waits for a file that is gone, or for whoever wrote a new one", () => play(async (name, s) => {
  s.ended = new Date(Date.now() - 4999).toISOString();
  await setTimeout(20); // the clock of a file system ticks every few milliseconds
  // The last file that the run has seen by then, as long as nobody has committed it. Nothing shows one that went before that.
  if (LEFT[name]) s.known = LEFT[name];
  const file = git(s.project, "status", "--porcelain") && s.known;
  if (file) renameSync(s.at(file), join(dir, file));
  else writeFileSync(s.at("mine"), "notes");
  await assert.rejects(s.next(), file ? /Put the files of the run back|is gone or changed|seen in \S+ is newer/ : /with 1 uncommitted paths|mine in \S+ is newer/, `${name}: ${file || "mine"}`);
  if (file) renameSync(join(dir, file), s.at(file));
  else rmSync(s.at("mine"));
  s.ended = undefined;
}));
