// Who holds a checkout: one run at a time, lent from a parent to its child, and kept until the writers of a stopped run
// have ended. Real repositories, played runs and threads of T3. Each scenario has its own project with a worktree.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { provenTo, sandbox } from "../support/repos.mjs";
import { commands, git, records } from "../support/runtime.mjs";

const { dir: tmp, repo, cleanup: removeFiles } = sandbox("owner");
after(removeFiles);
const { versions } = await import("../../workflows/src/engine/versions.mjs");
const { git: workflowGit, tree } = await import("../../workflows/src/git/tree.mjs");
const { awaitHandoff, claim, onBranch, release } = await import("../../workflows/src/runs/ownership.mjs");
const { pace, settled } = await import("../../workflows/src/runs/runs.mjs");
const { worktreeOf } = await import("../../workflows/src/runs/worktrees.mjs");
const { inherit, keptKey } = await import("../../workflows/src/loop/continue.mjs");
const { placeOf } = await import("../../workflows/src/loop/setup.mjs");
const { default: loop } = await import("../../workflows/review-loop.mjs");
pace.look = 1;

let runs, writer; // the runs of T3 by their ids, and the thread of the session `agent`
beforeEach(() => {
  records.clear();
  commands.runs = runs = {};
  commands.threads = { writer: () => writer };
});
// `project` with the branch `topic` in a worktree of its own, which `alias` leads to as well. `place` finds and claims
// the place of the review loop `id`; `owners` are the runs that hold the worktree.
const scene = (name) => {
  const project = repo(name);
  const worktree = join(tmp, "o", `${name}-topic`);
  const alias = join(tmp, `${name}-alias`);
  git(project, "worktree", "add", "-qb", "topic", worktree);
  symlinkSync(worktree, alias);
  return {
    project, worktree, alias, file: join(worktree, "uncommitted"), base: git(project, "rev-parse", "main"),
    place: (id, extra = {}, previous) => placeOf({ project, worktree, ...extra }, previous, id).run(),
    owners: () => records.get(`worktrees${worktree}`),
  };
};
const waiting = (id, status = "waiting") => { runs[id] = { run: { status, endedAt: null }, steps: [] }; };
// The run `id` waits for its child of `workflow`, which it started under the key `id`.
const lend = (id, child, workflow = "review-loop") => {
  records.set(`children/${workflow}/${id}`, { parent: id, id: child, workflow, key: id });
  waiting(id);
};
const cancelled = (steps) => ({ run: { status: "cancelled", workflow: "review-loop", version: versions["review-loop"], endedAt: now }, steps });
const now = new Date(0).toISOString();
const cleanup = (status) => ({ name: "onEnd", status, startedAt: now });
const agent = { name: "coder", kind: "agent", threadId: "writer", status: "failed" };
const epic = { id: "feature", repo: "platform", working: ["platform"], platform: "/o/platform", gaps: [] };

test("the workflow's git reads a worktree with GIT_TRACE set", async () => {
  const { project, worktree, place } = scene("traced");
  const head = git(worktree, "rev-parse", "HEAD");
  const trace = process.env.GIT_TRACE;
  try {
    process.env.GIT_TRACE = "1";
    assert.deepEqual(await tree(worktree).run(), { head, branch: "topic", dirty: 0 });
    assert.equal(await workflowGit(worktree, "rev-parse", "HEAD").run(), head);
    assert.equal((await place("traced")).common, join(project, ".git"));
    await assert.rejects(workflowGit(worktree, "rev-parse", "--verify", "absent").run(), /fatal:/);
  } finally {
    if (trace === undefined) delete process.env.GIT_TRACE;
    else process.env.GIT_TRACE = trace;
  }
});

test("a loop works in the worktree it is given, else in its thread's, else in the project, and only a registered Git root is a place", async () => {
  const { project, worktree, place, owners } = scene("linked");
  commands.threads = { bare: { threadId: "bare" }, linked: { worktreePath: worktree }, foreign: { worktreePath: repo("foreign") } };
  assert.equal((await place("given", { thread: "bare" })).worktree, worktree);
  await release("given").run();
  assert.equal((await place("thread", { thread: "linked", worktree: undefined })).worktree, worktree);
  await release("thread").run();
  assert.equal((await place("project", { thread: "bare", worktree: undefined })).worktree, project);
  await assert.rejects(place("wrong", { thread: "foreign", worktree: undefined }), /not a worktree/);
  mkdirSync(join(worktree, "sub"));
  await assert.rejects(place("wrong", { worktree: join(worktree, "sub") }), /not a Git root/);
  assert.equal(owners(), undefined);
});

test("of two runs that read a free checkout together one gets it, also when the other comes by another path", async (t) => {
  const { alias, worktree, place, owners } = scene("raced");
  for (const id of ["a", "b"]) waiting(id, "paused");
  // Each claim has read the owners before the other writes them: only the update can refuse the second.
  const { entry } = T3.store;
  const both = Promise.withResolvers();
  let reads = 0;
  const together = t.mock.method(T3.store, "entry", (key, schema) => {
    const owned = entry(key, schema);
    const wait = () => Effect.promise(() => (++reads === 2 && both.resolve(), both.promise));
    return key.startsWith("worktrees") ? { ...owned, get: Effect.tap(owned.get, wait) } : owned;
  });
  const claims = await Promise.allSettled([place("a"), place("b", { worktree: alias })]);
  together.mock.restore();
  assert.equal(claims.filter((c) => c.status === "fulfilled").length, 1);
  assert.match(claims.find((c) => c.status === "rejected").reason.message, /Another run claimed/);
  const first = claims[0].value ? "a" : "b";
  const setup = claims.find((c) => c.value).value;
  assert.equal(setup.worktree, worktree);
  assert.deepEqual(await place(first), setup, "a replay of the claim finds it made");
  await assert.rejects(place("third"), /paused/);
  await assert.rejects(place("forged", { parent: { run: first, key: "forged", branch: "topic" } }), /did not hand/);
  assert.deepEqual(owners(), [first]);
});

test("a continuation takes over the place of the run it goes on from, and no other checkout, repository, branch or history", async () => {
  const { project, worktree, alias, place } = scene("continued");
  const other = repo("neighbour");
  const setup = await place("first");
  const { project: _, at: __, ...kept } = setup;
  records.set(keptKey("first"), { ...kept, task: "paint", feedback: "", gaps: [], history: [], evidence: [], answers: [], round: 1 });
  runs.first = cancelled([cleanup("completed")]);
  const previous = await inherit("first").run();
  assert.deepEqual(await place("next", { worktree: alias }, previous), setup);
  await release("next").run();
  await assert.rejects(place("wrong", { worktree: project }, previous), /Continue in/);
  await assert.rejects(place("wrong", {}, { ...previous, common: other }), /original repository/);
  git(worktree, "switch", "-qc", "changed");
  await assert.rejects(place("wrong", {}, previous), /Continue in/);
  git(worktree, "switch", "-q", "--orphan", "separate");
  git(worktree, "commit", "--allow-empty", "-qm", "unrelated");
  git(worktree, "branch", "-m", "topic", "original");
  git(worktree, "branch", "-m", "topic");
  await assert.rejects(place("wrong", { base: "HEAD" }, previous), /does not descend/);
});

test("a loop that goes on gets the worktree as the run before it left it, or the end of the writer that was cut short there", async () => {
  const at = { head: "a".repeat(40), branch: "topic", dirty: 1, work: ["w"] };
  const kept = { base: "b", branch: "topic", worktree: "/w", common: "/w/.git", task: "paint", feedback: "", gaps: [], history: [], evidence: [], answers: [], round: 1, at };
  const step = (name, kind = "step", status = "completed") => ({ name, kind, status, startedAt: now, ...(kind === "agent" && { threadId: "writer" }) });
  const before = [step("setup"), step("keep-setup")];
  const coded = [...before, step("coder-1/checkout"), step("coder-1", "agent"), step("coder-1/left"), step("keep-coder-1")];
  for (const [steps, known] of [
    [before, true], [[...before, step("coder-1/laws"), step("coder-1/checkout")], true], [[...before, step("coder-1", "agent", "failed")], false],
    [coded, true], [[...coded, step("ci-1", "step", "failed")], true], [[...coded, step("ci-1"), step("keep-ci-1"), step("reviewer-1", "agent")], true],
    [[...coded, step("ci-1"), step("keep-ci-1"), step("check-1-1", "step", "failed")], true], [[...coded, step("coder-2", "agent"), step("keep-coder-2", "step", "failed")], false],
  ]) {
    records.set(keptKey("cut"), kept);
    runs.cut = { ...cancelled([]), steps: [...steps, cleanup("completed")] };
    writer = { threadId: "writer", status: "interrupted", activeRunId: null, updatedAt: now };
    // The scripts left no trace here, so none of them has begun (tests/loop/continue.test.mjs has the others).
    const { left, cut } = await inherit("cut", true).run();
    assert.deepEqual([left, cut], known ? [at, undefined] : [undefined, { run: "cut", at, end: Date.parse(now) + 5000 }], steps.map(({ name }) => name).join());
  }
  // An ended loop says it in its result. Without that, its last writer counts.
  for (const left of [at, undefined]) {
    records.set("run-results/cut", { disposition: "stopped", outcome: "limit", worktree: "/w", branch: "topic", head: "c", score: null, summary: null, ...(left && { left }) });
    const taken = await inherit("cut", true).run();
    assert.deepEqual([taken.left, taken.cut?.run], left ? [left, undefined] : [undefined, "cut"]);
  }
});

test("an uncommitted edit of the owner stops a loop and an epic before they touch the checkout", async () => {
  const { project, worktree, alias, file, base, place } = scene("edited");
  writeFileSync(file, "owner edit");
  await assert.rejects(place("alone"), /uncommitted/);
  await release("alone").run();
  await assert.rejects(worktreeOf(project, "epic/feature", base, alias, { id: "feature" }).run(), /uncommitted/);
  assert.equal(git(worktree, "branch", "--show-current"), "topic");
  assert.equal(git(project, "branch", "--list", "epic/feature"), "");
  assert.equal(readFileSync(file, "utf8"), "owner edit");
});

test("a program's build starts only on its milestone branch", async () => {
  const { worktree, place } = scene("milestone");
  await claim(worktree, { id: "builder" }).run();
  lend("builder", "start");
  const parent = { run: "builder", key: "builder", branch: "milestone/p-m1" };
  await assert.rejects(place("start", { parent, base: "HEAD" }), /Expected a clean milestone\/p-m1 in .*, found topic/);
  git(worktree, "branch", "-m", "milestone/p-m1");
  // Nor at another commit than the one that its program accepted.
  await assert.rejects(place("start", { parent: { ...parent, head: "0".repeat(40) }, base: "HEAD" }), /Expected a clean milestone\/p-m1 in .* at 0{40}, found milestone\/p-m1/);
  assert.equal((await place("start", { parent: { ...parent, head: git(worktree, "rev-parse", "HEAD") }, base: "HEAD" })).branch, "milestone/p-m1");
});

test("a child waits until its parent has recorded the start, and none but the reserved child gets in", async () => {
  lend("feature", null);
  const slot = records.get("children/review-loop/feature");
  T3.runs = () => Effect.succeed([{ workflow: "review-loop", key: "feature", id: "loop" }]);
  const handoff = (id) => awaitHandoff({ run: "feature", key: "feature" }, "review-loop", id).run();
  let waits = 0;
  T3.sleep = () => Effect.sync(() => { if (++waits === 5) slot.id = "loop"; });
  await assert.rejects(handoff("intruder"), /Cannot verify/);
  await handoff("loop");
  assert.equal(waits, 5);
  await assert.rejects(handoff("intruder"), /No reservation/);
  // A parent that never records the start pauses the child, which then goes on at a resume.
  slot.id = null;
  waits = -100;
  await assert.rejects(handoff("loop"), /Resume it, then resume this run/);
  assert.equal(waits, -77);
  slot.id = "loop";
  await handoff("loop");
});

test("a loop works in the worktree that its parent lent, and in no other one at that place, on whatever branch that stands", async () => {
  const { worktree, place, owners } = scene("replaced");
  await claim(worktree, { id: "program" }).run();
  lend("program", "loop");
  const parent = { run: "program", key: "program", branch: "topic", lender: "program/replaced" };
  await assert.rejects(place("loop", { parent }), /was not created by program\/replaced, so nothing in it changes/);
  provenTo(worktree, "program/other");
  await assert.rejects(place("loop", { parent }), /was not created by program\/replaced/);
  provenTo(worktree, "program/replaced");
  const setup = await place("loop", { parent });
  assert.deepEqual([setup.creator, owners()], ["program/replaced", ["program", "loop"]]);
  // Every later look at the checkout asks again.
  assert.equal((await onBranch(setup).run()).branch, "topic");
  provenTo(worktree, "program/other");
  await assert.rejects(onBranch(setup).run(), /was not created by program\/replaced/);
});

test("program, epic and loop hand one checkout down, and the next loop starts only after its sibling settles", async () => {
  const { project, worktree, alias, file, base, place, owners } = scene("nested");
  await claim(worktree, { id: "program" }).run();
  provenTo(worktree, "program/nested");
  lend("program", "feature", "epic");
  const build = () => worktreeOf(project, "epic/feature", base, alias, { id: "feature", parent: "program", key: "program", workflow: "epic", lender: "program/nested" }).run();
  await build();
  await build();
  assert.deepEqual(owners(), ["program", "feature"]);
  writeFileSync(file, "seam");
  lend("feature", "loop");
  const parent = { run: "feature", key: "feature", branch: "epic/feature" };
  const from = (head) => ({ base, parent: { ...parent, epic, head } });
  await assert.rejects(place("loop", from(base)), /uncommitted/);
  git(worktree, "add", "uncommitted");
  git(worktree, "commit", "-qm", "feat: commit seam");
  await assert.rejects(place("loop", from(base)), /Expected a clean epic\/feature.* at /);
  const seam = from(git(worktree, "rev-parse", "HEAD"));
  const checkpoint = await place("loop", seam);
  assert.equal(checkpoint.branch, "epic/feature");
  assert.equal(checkpoint.base, base);
  assert.deepEqual(owners(), ["program", "feature", "loop"]);
  writeFileSync(file, "unfinished loop");
  waiting("loop");
  await assert.rejects(place("other", seam), /belongs to run loop/);
  runs.loop = cancelled([cleanup("completed")]);
  lend("feature", "more");
  // The next loop finds the worktree as the one before left it, or as somebody has changed it since.
  const goOn = (left) => place("more", { parent: { ...parent, epic } }, { ...checkpoint, left });
  const left = await tree(worktree).run();
  assert.deepEqual([left.head, left.dirty], [checkpoint.at.head, 1]);
  await assert.rejects(goOn(checkpoint.at), /Expected a clean epic\/feature in .* at .* with 1 uncommitted paths/);
  await assert.rejects(goOn({ ...left, head: base }), new RegExp(`Expected epic/feature in .* at ${base} with 1 uncommitted paths as they were, found epic/feature at ${left.head} with 1 uncommitted paths\\.`));
  assert.deepEqual((await goOn(left)).at, left);
  // Another text of the same file is another state.
  writeFileSync(file, "unfinished lamp");
  await assert.rejects(goOn(left), /with 1 uncommitted paths, changed since\./);
  writeFileSync(file, "unfinished loop");
  // A cancelled loop could not say it.
  await goOn();
  assert.equal(readFileSync(file, "utf8"), "unfinished loop");
  assert.deepEqual(owners(), ["program", "feature", "more"]);
  await release("more").run();
  await release("feature").run();
  await assert.rejects(place("outsider"), /belongs to run program/);
  assert.deepEqual(owners(), ["program"]);
});

test("a cancelled run settles once T3 ended its cleanup, and never with a failed writer whose thread is unknown", async () => {
  const script = { name: "ci", status: "failed", startedAt: now };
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
    const { worktree, place, owners } = scene(status);
    await claim(worktree, { id: "old" }).run();
    runs.old = { run: { status, endedAt: now }, steps: [agent, cleanup("completed")] };
    writer = { threadId: "writer", status: "running", activeRunId: "turn" };
    await assert.rejects(place("new"), /Agent stop unconfirmed.*writer/);
    assert.deepEqual(owners(), ["old"]);
    writer = { ...writer, status: "interrupted", activeRunId: null };
    assert.equal((await place("new")).worktree, worktree);
    assert.deepEqual(owners(), ["new"]);
  }
});

test("a cancel that preempts the idle check waits for the writer's background work, then for the cleanup's retries", async () => {
  const { project, worktree, place, owners } = scene("submitted");
  await claim(worktree, { id: "submitted" }).run();
  const end = { ...cleanup("failed"), attempts: 4 };
  runs.submitted = cancelled([{ ...agent, status: "completed" }, end]);
  writer = { threadId: "writer", status: "completed", activeRunId: null, pendingBackgroundTasks: [{ kind: "subagent", taskId: "docs" }] };
  const cancel = () => loop.onEnd({ project, parent: {} }, { id: "submitted", outcome: "cancelled" }).run();
  for (let n = 0; n < end.attempts; n++) await assert.rejects(cancel(), /Agent stop unconfirmed.*writer/);
  await assert.rejects(place("next"), /Agent stop unconfirmed.*writer/);
  assert.deepEqual(owners(), ["submitted"]);
  delete writer.pendingBackgroundTasks;
  end.attempts--;
  await assert.rejects(place("next"), /Cleanup failed/);
  end.attempts++;
  assert.equal((await place("next")).worktree, worktree);
});

test("a failed cleanup of the hints leaves the checkout free", async (t) => {
  const { project, place, owners } = scene("hinted");
  await place("ended");
  assert.deepEqual(owners(), ["ended"]);
  const { entry } = T3.store;
  t.mock.method(T3.store, "entry", (key, schema) => key.startsWith("review-loop/receipt/")
    ? { delete: Effect.fail(new Error("Cannot drop the receipt")) } : entry(key, schema));
  await assert.rejects(loop.onEnd({ project }, { id: "ended", outcome: "completed" }).run(), /Cannot drop the receipt/);
  assert.equal(owners(), undefined);
});

test("a failed cleanup settles only with the record of an idle cancellation", async () => {
  runs.broken = cancelled([cleanup("failed")]);
  await assert.rejects(settled("broken").run(), /Cleanup failed/);
  records.set("cancellation/broken", "idle");
  await settled("broken").run();
});
