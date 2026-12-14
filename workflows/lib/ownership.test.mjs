// Real repositories, fake T3. Every call that could inspect the server goes through this stub.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { versions } from "./versions.mjs";
import { git, projectCommand, records } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "owner-"));
const project = join(tmp, "o", "paint");
const other = join(tmp, "o", "other");
const alias = join(tmp, "alias");
const worktree = join(tmp, "o", "topic");
const runs = new Map();
let threadPath, writer;
const { execFile } = childProcess;
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (projectCommand(file, args)) return execFile(file, args, options, done);
  assert.equal(file, "t3");
  if (args[0] === "thread" && args[2] === "writer") return done(null, JSON.stringify({ thread: writer }), "");
  if (args[0] === "thread") return done(null, JSON.stringify({ thread: { worktreePath: threadPath } }), "");
  const reply = runs.get(args[2]);
  assert.ok(reply, args[2]);
  done(null, JSON.stringify(typeof reply === "function" ? reply() : reply), "");
});
syncBuiltinESMExports();

const { claim, release } = await import("./ownership.mjs");
const { worktreeOf } = await import("./epic-repos.mjs");
const { placeOf } = await import("./review-loop-setup.mjs");
const { inherit, keptKey } = await import("./review-loop-continue.mjs");
const { settled, git: workflowGit, tree } = await import("./shell.mjs");
const place = (id, extra = {}, previous) => placeOf({ project, worktree, ...extra }, previous, id).run();
const parent = (id, child) => {
  const workflow = id === "program" ? "epic" : "review-loop";
  records.set(`children/${workflow}/${id}`, { parent: id, id: child, workflow, key: id });
  runs.set(id, {
    run: { status: "waiting", endedAt: null },
    steps: [],
  });
};
const cancelled = (steps) => ({ run: { status: "cancelled", workflow: "review-loop", version: versions["review-loop"] }, steps });

try {
  for (const root of [project, other]) {
    mkdirSync(root, { recursive: true });
    git(root, "init", "-qb", "main");
    git(root, "config", "core.hooksPath", "/dev/null");
    git(root, "commit", "--allow-empty", "-qm", "start");
  }
  git(project, "worktree", "add", "-qb", "topic", worktree);
  symlinkSync(worktree, alias);
  const head = git(worktree, "rev-parse", "HEAD");
  const trace = process.env.GIT_TRACE;
  try {
    process.env.GIT_TRACE = "1";
    assert.deepEqual(await tree(worktree).run(), { head, branch: "topic", dirty: 0 });
    assert.equal(await workflowGit(worktree, "rev-parse", "HEAD").run(), head);
    assert.equal((await place("traced")).common, join(project, ".git"));
    await release("traced").run();
    await assert.rejects(workflowGit(worktree, "rev-parse", "--verify", "absent").run(), /fatal:/);
  } finally {
    if (trace === undefined) delete process.env.GIT_TRACE;
    else process.env.GIT_TRACE = trace;
  }
  // A skill that selected a linked worktree must keep it even if the thread now has none.
  assert.equal((await place("linked", { thread: "thread" })).worktree, worktree);
  await release("linked").run();
  threadPath = other;
  await assert.rejects(place("wrong", { thread: "thread", worktree: undefined }), /not a worktree/);
  mkdirSync(join(worktree, "sub"));
  await assert.rejects(place("wrong", { worktree: join(worktree, "sub") }), /not a Git root/);

  // Two aliases can pass the initial read together. The atomic update decides the winner.
  for (const id of ["a", "b"]) runs.set(id, { run: { status: "paused", endedAt: null }, steps: [] });
  const claims = await Promise.allSettled([place("a"), place("b", { worktree: alias })]);
  assert.equal(claims.filter((c) => c.status === "fulfilled").length, 1);
  assert.match(claims.find((c) => c.status === "rejected").reason.message, /belongs to run|Another run claimed/);
  const first = claims[0].value ? "a" : "b";
  const setup = claims.find((c) => c.value).value;
  assert.equal(setup.worktree, worktree);
  assert.deepEqual(await place(first), setup);
  await assert.rejects(place("third"), /paused/);
  await assert.rejects(place("forged", { waited: { run: first } }), /did not hand/);
  await release(first).run();

  records.set(keptKey(first), { ...setup, task: "paint", feedback: "", gaps: [], history: [], evidence: [], answers: [], round: 1 });
  runs.set(first, cancelled([{ name: "onEnd", status: "completed" }]));
  const previous = await inherit(first).run();
  assert.deepEqual(await place("next", { worktree: alias }, previous), setup);
  await release("next").run();
  await assert.rejects(place("wrong", { worktree: project }, previous), /Continue in/);
  await assert.rejects(place("wrong", {}, { ...previous, common: other }), /original repository/);
  git(worktree, "switch", "-qc", "changed");
  await assert.rejects(place("wrong", {}, previous), /Continue in/);
  git(worktree, "switch", "-q", "topic");
  git(worktree, "switch", "--orphan", "separate");
  git(worktree, "commit", "--allow-empty", "-qm", "unrelated");
  git(worktree, "branch", "-m", "topic", "original");
  git(worktree, "branch", "-m", "topic");
  await assert.rejects(place("wrong", { base: "HEAD" }, previous), /does not descend/);
  await release("wrong").run();

  const file = join(worktree, "uncommitted");
  writeFileSync(file, "owner edit");
  const epic = { id: "feature", repo: "root" };
  await assert.rejects(place("fake", { epic }), /uncommitted/);
  await release("fake").run();
  const base = git(project, "rev-parse", "main");
  const prepare = () => worktreeOf(project, "epic/feature", base, alias, { id: "feature" }).run();
  await assert.rejects(prepare(), /uncommitted/);
  assert.equal(git(worktree, "branch", "--show-current"), "topic");
  assert.equal(git(project, "branch", "--list", "epic/feature"), "");
  assert.equal(readFileSync(file, "utf8"), "owner edit");
  rmSync(file);
  await release("feature").run();

  await claim(worktree, { id: "builder" }).run();
  parent("builder", "start");
  await assert.rejects(place("start", {
    waited: { run: "builder", key: "builder" }, branch: "milestone/p-m1", base: "HEAD",
  }), /Expected milestone.*topic/);
  await release("start").run();
  await release("builder").run();

  // Program → epic → loop. The next dependent loop can start only after its sibling settles.
  await claim(worktree, { id: "program" }).run();
  parent("program", "feature");
  const build = () => worktreeOf(project, "epic/feature", base, alias, { id: "feature", parent: "program", key: "program", workflow: "epic" }).run();
  await build();
  await build();
  writeFileSync(file, "seam");
  parent("feature", "loop");
  const child = { epic: { ...epic, head: base }, base, waited: { run: "feature", key: "feature" } };
  const { awaitHandoff } = await import("./ownership.mjs");
  const slot = records.get("children/review-loop/feature");
  slot.id = null;
  T3.runs = () => Effect.succeed([{ workflow: "review-loop", key: "feature", id: "loop" }]);
  const handoff = (id) => awaitHandoff(child.waited, "review-loop", id).run();
  await assert.rejects(handoff("intruder"), /Cannot verify/);
  let waits = 0;
  T3.sleep = () => Effect.sync(() => {
    assert.deepEqual(records.get(`worktrees${worktree}`), ["program", "feature"]);
    if (++waits === 5) slot.id = "loop";
  });
  await handoff("loop");
  assert.equal(waits, 5);
  // A parent that never records the start pauses the child, which then goes on at a resume.
  slot.id = null;
  waits = -100;
  await assert.rejects(handoff("loop"), /Resume it, then resume this run/);
  assert.equal(waits, -77);
  slot.id = "loop";
  await assert.rejects(handoff("intruder"), /No reservation/);
  await assert.rejects(place("loop", child), /uncommitted/);
  git(worktree, "add", "uncommitted");
  git(worktree, "commit", "-qm", "feat: commit seam");
  await assert.rejects(place("loop", child), /Expected epic\/feature.* at /);
  child.epic.head = git(worktree, "rev-parse", "HEAD");
  const checkpoint = await place("loop", child);
  assert.equal(checkpoint.branch, "epic/feature");
  assert.equal(checkpoint.base, base);
  writeFileSync(file, "unfinished loop");
  runs.set("loop", { run: { status: "waiting", endedAt: null }, steps: [] });
  await assert.rejects(place("other", child), /belongs to run loop/);
  runs.set("loop", cancelled([{ name: "onEnd", status: "completed" }]));
  parent("feature", "more");
  await place("more", { epic, waited: child.waited }, checkpoint);
  assert.equal(readFileSync(file, "utf8"), "unfinished loop");
  await release("more").run();
  await release("feature").run();
  await assert.rejects(place("outsider"), /belongs to run program/);
  await release("program").run();
  git(worktree, "restore", "uncommitted");

  // A process can restart after cancellation but before T3 starts cleanup.
  const now = new Date(0).toISOString();
  const script = { name: "ci", status: "failed", startedAt: now };
  const cleanup = (status) => ({ name: "onEnd", status, startedAt: now });
  const pending = [[script], [cleanup("running")], [cleanup("completed"), { kind: "agent", status: "running" }], [cleanup("completed")]];
  runs.set("draining", () => cancelled(pending.shift()));
  await settled("draining", { every: 1 }).run();
  assert.equal(pending.length, 0);
  const retired = cancelled([script]);
  retired.run.version--;
  runs.set("retired", retired);
  await settled("retired", { every: 1 }).run();
  runs.set("missing", cancelled([]));
  await assert.rejects(settled("missing", { every: 0 }).run(), /Cleanup pending/);

  // A failed step with a thread can still be writing after a stop or a cancel.
  const agent = { name: "coder", kind: "agent", threadId: "writer", status: "failed" };
  retired.steps.push({ ...agent, threadId: null, detail: "its turn could not be stopped" });
  await assert.rejects(settled("retired").run(), /without its thread id/);
  for (const status of ["stopped", "cancelled"]) {
    await claim(worktree, { id: "old" }).run();
    runs.set("old", { run: { status, endedAt: now }, steps: [agent, cleanup("completed")] });
    writer = { threadId: "writer", status: "running", activeRunId: "turn" };
    await assert.rejects(place("new"), /Agent stop unconfirmed.*writer/);
    assert.deepEqual(records.get(`worktrees${worktree}`), ["old"]);
    writer = { ...writer, status: "interrupted", activeRunId: null };
    assert.equal((await place("new")).worktree, worktree);
    await release("new").run();
  }
  // Cancellation can preempt the idle check after the writer returned its result.
  await claim(worktree, { id: "submitted" }).run();
  const end = { ...cleanup("failed"), attempts: 4 };
  runs.set("submitted", cancelled([{ ...agent, status: "completed" }, end]));
  writer = { threadId: "writer", status: "completed", activeRunId: null, pendingBackgroundTasks: [{ kind: "subagent", taskId: "docs" }] };
  const { default: loop } = await import("../review-loop.mjs");
  const cancel = () => loop.onEnd({ project, waited: {} }, { id: "submitted", outcome: "cancelled" }).run();
  for (let n = 0; n < end.attempts; n++) await assert.rejects(cancel(), /Agent stop unconfirmed.*writer/);
  await assert.rejects(place("next"), /Agent stop unconfirmed.*writer/);
  assert.deepEqual(records.get(`worktrees${worktree}`), ["submitted"]);
  delete writer.pendingBackgroundTasks;
  end.attempts--;
  await assert.rejects(place("next"), /Cleanup failed/);
  end.attempts++;
  assert.equal((await place("next")).worktree, worktree);
  await release("next").run();
  // A failed cleanup of the lessons must leave the checkout free.
  await place("ended");
  const { transaction } = T3.store;
  T3.store.transaction = () => Effect.fail(new Error("Cannot prune lessons"));
  await assert.rejects(loop.onEnd({ project }, { id: "ended", outcome: "completed" }).run(), /Cannot prune lessons/);
  T3.store.transaction = transaction;
  assert.equal(records.has(`worktrees${worktree}`), false);

  runs.set("broken", cancelled([cleanup("failed")]));
  await assert.rejects(settled("broken", { every: 1 }).run(), /Cleanup failed/);
  records.set("cancellation/broken", "idle");
  await settled("broken").run();
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(tmp, { recursive: true, force: true });
}
