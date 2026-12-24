// Real repositories, fake T3. Every call that could inspect the server goes through this stub.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { versions } from "../../workflows/src/engine/versions.mjs";
import { commands, git, records } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { dir: tmp, repo, cleanup: removeFiles } = sandbox("owner");
after(removeFiles);
const project = repo("paint");
const other = repo("other");
const alias = join(tmp, "alias");
const worktree = join(tmp, "o", "topic");
git(project, "worktree", "add", "-qb", "topic", worktree);
symlinkSync(worktree, alias);
const runs = commands.runs;
let threadPath, writer;
commands.threads = { thread: () => ({ worktreePath: threadPath }), writer: () => writer };

const { claim, release } = await import("../../workflows/src/runs/ownership.mjs");
const { worktreeOf } = await import("../../workflows/src/runs/worktrees.mjs");
const { placeOf } = await import("../../workflows/src/loop/setup.mjs");
const { inherit, keptKey } = await import("../../workflows/src/loop/continue.mjs");
const { pace, settled } = await import("../../workflows/src/runs/runs.mjs");
pace.look = 1;
const { git: workflowGit, tree } = await import("../../workflows/src/engine/shell.mjs");
const place = (id, extra = {}, previous) => placeOf({ project, worktree, ...extra }, previous, id).run();
const parent = (id, child) => {
  const workflow = id === "program" ? "epic" : "review-loop";
  records.set(`children/${workflow}/${id}`, { parent: id, id: child, workflow, key: id });
  runs[id] = { run: { status: "waiting", endedAt: null }, steps: [] };
};
const cancelled = (steps) => ({ run: { status: "cancelled", workflow: "review-loop", version: versions["review-loop"] }, steps });
const { default: loop } = await import("../../workflows/review-loop.mjs");
const base = git(project, "rev-parse", "main");
const file = join(worktree, "uncommitted");
const epic = { id: "feature", repo: "root" };
const now = new Date(0).toISOString();
const script = { name: "ci", status: "failed", startedAt: now };
const cleanup = (status) => ({ name: "onEnd", status, startedAt: now });
const agent = { name: "coder", kind: "agent", threadId: "writer", status: "failed" };

test("the workflow's git reads a worktree with GIT_TRACE set", async () => {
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
});

test("a selected linked worktree is kept even if the thread has none, and only a registered Git root is a place", async () => {
  assert.equal((await place("linked", { thread: "thread" })).worktree, worktree);
  await release("linked").run();
  threadPath = other;
  await assert.rejects(place("wrong", { thread: "thread", worktree: undefined }), /not a worktree/);
  mkdirSync(join(worktree, "sub"));
  await assert.rejects(place("wrong", { worktree: join(worktree, "sub") }), /not a Git root/);
});

test("of two aliases that pass the first read together one wins, and only its continuation takes the place over", async (t) => {
  for (const id of ["a", "b"]) runs[id] = { run: { status: "paused", endedAt: null }, steps: [] };
  // Each claim has read the owners before the other writes them: only the update can refuse the second.
  const { entry } = T3.store;
  const both = Promise.withResolvers();
  let reads = 0;
  const together = t.mock.method(T3.store, "entry", (key, schema) => {
    const owners = entry(key, schema);
    const wait = () => Effect.promise(() => (++reads === 2 && both.resolve(), both.promise));
    return key.startsWith("worktrees") ? { ...owners, get: Effect.tap(owners.get, wait) } : owners;
  });
  const claims = await Promise.allSettled([place("a"), place("b", { worktree: alias })]);
  together.mock.restore();
  assert.equal(claims.filter((c) => c.status === "fulfilled").length, 1);
  assert.match(claims.find((c) => c.status === "rejected").reason.message, /Another run claimed/);
  const first = claims[0].value ? "a" : "b";
  const setup = claims.find((c) => c.value).value;
  assert.equal(setup.worktree, worktree);
  assert.deepEqual(await place(first), setup);
  await assert.rejects(place("third"), /paused/);
  await assert.rejects(place("forged", { waited: { run: first } }), /did not hand/);
  await release(first).run();

  const { project: _, ...kept } = setup;
  records.set(keptKey(first), { ...kept, task: "paint", feedback: "", gaps: [], history: [], evidence: [], answers: [], round: 1 });
  runs[first] = cancelled([{ name: "onEnd", status: "completed" }]);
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
});

test("an uncommitted edit of the owner stops a loop and an epic before they touch the checkout", async () => {
  writeFileSync(file, "owner edit");
  await assert.rejects(place("fake", { epic }), /uncommitted/);
  await release("fake").run();
  const prepare = () => worktreeOf(project, "epic/feature", base, alias, { id: "feature" }).run();
  await assert.rejects(prepare(), /uncommitted/);
  assert.equal(git(worktree, "branch", "--show-current"), "topic");
  assert.equal(git(project, "branch", "--list", "epic/feature"), "");
  assert.equal(readFileSync(file, "utf8"), "owner edit");
  rmSync(file);
  await release("feature").run();
});

test("a program's build starts only on its milestone branch", async () => {
  await claim(worktree, { id: "builder" }).run();
  parent("builder", "start");
  await assert.rejects(place("start", {
    waited: { run: "builder", key: "builder" }, branch: "milestone/p-m1", base: "HEAD",
  }), /Expected milestone.*topic/);
  await release("start").run();
  await release("builder").run();
});

test("program, epic and loop hand one checkout down, and the next loop starts only after its sibling settles", async () => {
  await claim(worktree, { id: "program" }).run();
  parent("program", "feature");
  const build = () => worktreeOf(project, "epic/feature", base, alias, { id: "feature", parent: "program", key: "program", workflow: "epic" }).run();
  await build();
  await build();
  writeFileSync(file, "seam");
  parent("feature", "loop");
  const child = { epic: { ...epic, head: base }, base, waited: { run: "feature", key: "feature" } };
  const { awaitHandoff } = await import("../../workflows/src/runs/ownership.mjs");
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
  runs.loop = { run: { status: "waiting", endedAt: null }, steps: [] };
  await assert.rejects(place("other", child), /belongs to run loop/);
  runs.loop = cancelled([{ name: "onEnd", status: "completed" }]);
  parent("feature", "more");
  await place("more", { epic, waited: child.waited }, checkpoint);
  assert.equal(readFileSync(file, "utf8"), "unfinished loop");
  await release("more").run();
  await release("feature").run();
  await assert.rejects(place("outsider"), /belongs to run program/);
  await release("program").run();
  git(worktree, "restore", "uncommitted");
});

test("a cancelled run settles once T3 ended its cleanup, and never with a failed writer whose thread is unknown", async () => {
  const pending = [[script], [cleanup("running")], [cleanup("completed"), { kind: "agent", status: "running" }], [cleanup("completed")]];
  runs.draining = () => cancelled(pending.shift());
  await settled("draining").run();
  assert.equal(pending.length, 0);
  const retired = cancelled([script]);
  retired.run.version--;
  runs.retired = retired;
  await settled("retired").run();
  runs.missing = cancelled([]);
  await assert.rejects(settled("missing").run(), /Cleanup pending/);
  retired.steps.push({ ...agent, threadId: null, detail: "its turn could not be stopped" });
  await assert.rejects(settled("retired").run(), /without its thread id/);
});

test("a failed agent step keeps the checkout while its thread can still be writing after a stop or a cancel", async () => {
  for (const status of ["stopped", "cancelled"]) {
    await claim(worktree, { id: "old" }).run();
    runs.old = { run: { status, endedAt: now }, steps: [agent, cleanup("completed")] };
    writer = { threadId: "writer", status: "running", activeRunId: "turn" };
    await assert.rejects(place("new"), /Agent stop unconfirmed.*writer/);
    assert.deepEqual(records.get(`worktrees${worktree}`), ["old"]);
    writer = { ...writer, status: "interrupted", activeRunId: null };
    assert.equal((await place("new")).worktree, worktree);
    await release("new").run();
  }
});

test("a cancel that preempts the idle check waits for the writer's background work, then for the cleanup's retries", async () => {
  await claim(worktree, { id: "submitted" }).run();
  const end = { ...cleanup("failed"), attempts: 4 };
  runs.submitted = cancelled([{ ...agent, status: "completed" }, end]);
  writer = { threadId: "writer", status: "completed", activeRunId: null, pendingBackgroundTasks: [{ kind: "subagent", taskId: "docs" }] };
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
});

test("a failed cleanup of the lessons leaves the checkout free", async () => {
  await place("ended");
  const { entry } = T3.store;
  T3.store.entry = (key, schema) => key.startsWith("review-loop/receipt/")
    ? { delete: Effect.fail(new Error("Cannot drop the receipt")) } : entry(key, schema);
  await assert.rejects(loop.onEnd({ project }, { id: "ended", outcome: "completed" }).run(), /Cannot drop the receipt/);
  T3.store.entry = entry;
  assert.equal(records.has(`worktrees${worktree}`), false);
});

test("a failed cleanup settles only with the record of an idle cancellation", async () => {
  runs.broken = cancelled([cleanup("failed")]);
  await assert.rejects(settled("broken").run(), /Cleanup failed/);
  records.set("cancellation/broken", "idle");
  await settled("broken").run();
});
