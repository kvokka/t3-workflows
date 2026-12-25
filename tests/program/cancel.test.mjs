// A program's run cancelled around the start of the run that builds its milestone: what it started is found by the
// reservation it made first, cancelled, and cleaned up before the reservation goes. Nothing else is touched.
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { keep, startedBy } from "../support/records.mjs";
import { sandbox } from "../support/repos.mjs";
import { commands, fakeStart, fakeStep, git, records } from "../support/runtime.mjs";

const { default: program } = await import("../../workflows/program.mjs");
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { buildOf } = await import("../../workflows/src/program/build.mjs");
const { claim } = await import("../../workflows/src/runs/ownership.mjs");
const { child } = await import("../../workflows/src/runs/runs.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");

const { repo, cleanup: removeFiles } = sandbox("cancel");
after(removeFiles);

const parent = "full-run";
const key = "p/m1";
const settings = settingsFrom("", "settings.toml");
let project, calls, active, cleanup, lost, scenarios = 0;
commands.runs[parent] = { run: { endedAt: null }, steps: [] };
// T3 shows no other run than the one started, with its cleanup as the scenario left it.
commands.on = (file, args) => {
  if (file !== "t3" || args[2] === parent) return;
  assert.deepEqual(args, ["workflow", "show", active.id, "--json"]);
  calls.push(cleanup);
  return { run: active, steps: [{ name: "onEnd", status: cleanup }] };
};
const interrupted = fakeStep((name, _, body) => /^(loop|epic)-1$/.test(name) ? Effect.fail(new Error("wait interrupted")) : body);
Object.assign(T3, {
  start: fakeStart(({ name: workflow }, input, options) => {
    assert.deepEqual([input.parent.run, input.parent.key, options.key], [parent, key, key]);
    active = { id: "mine", workflow, key, endedAt: null, status: "running" };
    if (lost) throw new Error("reply lost");
    return { runId: active.id };
  }),
  runs: ({ workflow, keyPrefix }) => Effect.sync(() => {
    if (workflow === "program") return [];
    if (!active) return [{ id: "foreign", workflow, key: "p/m1.2", endedAt: null }];
    assert.equal(workflow, active.workflow);
    assert.equal(keyPrefix, key);
    return [{ ...active, id: "foreign", key: "p/m1.2" }, active];
  }),
  cancel: (id) => Effect.sync(() => {
    calls.push(id);
    assert.equal(id, "mine");
    Object.assign(active, { endedAt: "now", status: "cancelled" });
  }),
});
// Each scenario has a program branch of its own, no run yet and an empty store.
beforeEach(() => {
  project = repo(`product${++scenarios}`, { branch: "program/p" });
  records.clear();
  calls = [];
  active = undefined;
  lost = false;
  cleanup = "completed";
  T3.step = interrupted;
});
const finish = () => program.onEnd({ project, program: "p", goal: "Buy" }, { id: parent, outcome: "cancelled" }).run();
const input = () => ({ project, task: "Buy", parent: { plan: "", heads: {} } });
const startEpic = (run = parent) => child({ run, tag: "m1" }, "epic-1", "epic", key, input()).run();

for (const workflow of ["epic", "review-loop"]) for (const reply of ["given", "lost"])
  test(`a cancel after the start of ${workflow} with its reply ${reply} waits for its cleanup and leaves a parallel attempt alone`, async () => {
    lost = reply === "lost";
    const build = buildOf({
      input: { project, goal: "Buy" }, run: { id: parent }, id: "p", n: 1, m: "m1", branch: "program/p",
      setup: { loop: workflow === "review-loop", worktree: project, places: { platform: project } },
      milestone: { task: "Pay", title: "Buy", heads: { platform: git(project, "rev-parse", "program/p") } }, prompts: { task: "{{task}}" },
    });
    await assert.rejects(build("").run(), lost ? /reply lost/ : /wait interrupted/);
    const slot = `children/${workflow}/${key}`;
    assert.deepEqual(records.get(slot), { workflow, key, parent, id: lost ? null : "mine" });
    const other = `${slot}.2`;
    records.set(other, { workflow, key: "p/m1.2", parent: "another", id: "foreign" });
    cleanup = "failed";
    await assert.rejects(finish(), /Cleanup failed.*mine/);
    assert.ok(records.has(slot));
    cleanup = "completed";
    await finish();
    await finish();
    assert.deepEqual(calls, ["mine", "failed", "completed"]);
    assert.equal(records.has(slot), false);
    assert.equal(records.get(other).id, "foreign");
  });

test("a run somebody else started with the same key is neither taken over nor cancelled", async () => {
  active = { id: "earlier", workflow: "epic", key, endedAt: null, status: "running" };
  await assert.rejects(startEpic(), /already run earlier/);
  assert.equal(records.has(`children/epic/${key}`), false);
  await finish();
  assert.deepEqual(calls, []);
  assert.equal(active.endedAt, null);
});

test("a replay after a lost reply to the start finds the same run and starts no second one", async () => {
  lost = true;
  await assert.rejects(startEpic(), /reply lost/);
  assert.equal(records.get(`children/epic/${key}`).id, null);
  lost = false;
  await assert.rejects(startEpic(), /wait interrupted/);
  assert.equal(records.get(`children/epic/${key}`).id, "mine");
  // From here on no start is sent: the one that would lose its reply again never happens.
  lost = true;
  await assert.rejects(startEpic(), /wait interrupted/);
});

test("a child whose parent lost the reply to its start waits, and takes the checkout only once the parent has recorded it", async () => {
  git(project, "switch", "-qc", "milestone/p-m1");
  const work = { task: "Apply colour", project, worktree: project, parent: { branch: "milestone/p-m1" } };
  const start = () => child({ run: parent, tag: "m1" }, "loop-1", "review-loop", key, work).run();
  lost = true;
  await claim(project, { id: parent }).run();
  keep(parent, settings);
  await assert.rejects(start(), /reply lost/);
  let waits = 0;
  T3.sleep = () => Effect.promise(async () => {
    assert.deepEqual(records.get(`worktrees${project}`), [parent]);
    if (++waits === 3) {
      lost = false;
      await assert.rejects(start(), /wait interrupted/);
    }
  });
  T3.step = fakeStep((name, options, body) => name === "ci-command" ? Effect.fail(new Error("setup completed")) : interrupted(name, options, body));
  const handed = { ...work, parent: { ...work.parent, run: parent, key, tag: "m1" } };
  await assert.rejects(loop.body(handed, { id: "mine" }).run(), /setup completed/);
  assert.equal(waits, 3);
  assert.deepEqual(records.get(`worktrees${project}`), [parent, "mine"]);
  assert.equal(records.get("review-loop/runs/mine").worktree, project);
  await finish();
});

test("a start by another parent is refused, and a run found under another id than the recorded one is not cancelled", async () => {
  const slot = `children/epic/${key}`;
  active = { id: "foreign", workflow: "epic", key, endedAt: null, status: "running" };
  records.set(slot, { parent, workflow: "epic", key, id: "mine" });
  startedBy(parent, active);
  await assert.rejects(startEpic("other"), /already belongs/);
  await assert.rejects(finish(), /Cannot verify/);
  assert.deepEqual(calls, []);
  assert.equal(records.get(slot).id, "mine");
});
