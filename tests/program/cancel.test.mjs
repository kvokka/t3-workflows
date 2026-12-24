// Interrupt the real milestone start, before its waiting step can forward cancellation.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { commands, fakeStart, fakeStep, git, records } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { repo, cleanup: removeFiles } = sandbox("cancel");
after(removeFiles);
const root = repo("product", { branch: "program/p" });

const parent = "full-run";
const key = "p/m1";
const input = { root, program: "p", goal: "Buy" };
const calls = [];
let active, cleanup, lost;
commands.runs[parent] = { run: { endedAt: null }, steps: [] };
// T3 shows no other run than the one started, with its cleanup as the scenario left it.
commands.on = (file, args) => {
  if (file !== "t3" || args[2] === parent) return;
  assert.deepEqual(args, ["workflow", "show", active.id, "--json"]);
  calls.push(cleanup);
  return { run: active, steps: [{ name: "onEnd", status: cleanup }] };
};

Object.assign(T3, {
  step: fakeStep((name, _, body) => /^(loop|epic)-1$/.test(name) ? Effect.fail(new Error("wait interrupted")) : body),
  start: fakeStart(({ name: workflow }, { waited }, options) => {
    assert.equal(waited.run, parent);
    assert.equal(options.key, key);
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
const { buildOf } = await import("../../workflows/src/program/build.mjs");
const { default: program } = await import("../../workflows/program.mjs");
const finish = () => program.onEnd(input, { id: parent, outcome: "cancelled" }).run();

for (const workflow of ["epic", "review-loop"]) {
  test(`cancel after starting ${workflow} waits for its cleanup and leaves a parallel attempt alone`, async () => {
    for (lost of [false, true]) {
      active = undefined;
      calls.length = 0;
      const start = buildOf({
        input, run: { id: parent }, id: "p", n: 1, m: "m1", branch: "program/p",
        setup: { loop: workflow === "review-loop", worktree: root, places: { root } },
        milestone: { task: "Pay", title: "Buy", heads: { root: git(root, "rev-parse", "program/p") } }, prompts: { task: "{{task}}" },
      });
      await assert.rejects(start("").run(), lost ? /reply lost/ : /wait interrupted/);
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
    }
  });
}

test("a pre-existing run with the exact key cannot be borrowed or cancelled without a handoff", async () => {
  const { child } = await import("../../workflows/src/runs/runs.mjs");
  active = { id: "earlier", workflow: "epic", key, endedAt: null, status: "running" };
  calls.length = 0;
  await assert.rejects(child({ run: parent, tag: "m1" }, "epic-1", "epic", key, { root }).run(), /already run earlier/);
  assert.equal(records.has(`children/epic/${key}`), false);
  await finish();
  assert.deepEqual(calls, []);
  assert.equal(active.id, "earlier");
});

test("a replay after the start reply was lost can recover the same run", async () => {
  const { child } = await import("../../workflows/src/runs/runs.mjs");
  const start = () => child({ run: parent, tag: "m1" }, "epic-1", "epic", key, { root }).run();
  active = undefined;
  lost = true;
  await assert.rejects(start(), /reply lost/);
  lost = false;
  await assert.rejects(start(), /wait interrupted/);
  assert.equal(records.get(`children/epic/${key}`).id, "mine");
  lost = true;
  cleanup = "completed";
  await assert.rejects(start(), /wait interrupted/);
  await finish();
});

test("the child can complete setup after a lost dispatch reply and a delayed retry", async () => {
  const { child } = await import("../../workflows/src/runs/runs.mjs");
  const { claim } = await import("../../workflows/src/runs/ownership.mjs");
  const { default: loop } = await import("../../workflows/review-loop.mjs");
  const { step } = T3;
  const input = { task: "Apply colour", project: root, worktree: root, branch: "milestone/p-m1" };
  const start = () => child({ run: parent, tag: "m1" }, "loop-1", "review-loop", key, input).run();
  active = undefined;
  lost = true;
  await claim(root, { id: parent }).run();
  await assert.rejects(start(), /reply lost/);
  let waits = 0;
  T3.sleep = () => Effect.promise(async () => {
    assert.deepEqual(records.get(`worktrees${root}`), [parent]);
    if (++waits === 3) {
      lost = false;
      await assert.rejects(start(), /wait interrupted/);
    }
  });
  T3.step = fakeStep((name, options, body) => name === "ci-command" ? Effect.fail(new Error("setup completed")) : step(name, options, body));
  try {
    const waited = { run: parent, key, tag: "m1" };
    await assert.rejects(loop.body({ ...input, waited }, { id: "mine" }).run(), /setup completed/);
    assert.equal(waits, 3);
    assert.deepEqual(records.get(`worktrees${root}`), [parent, "mine"]);
    assert.equal(records.get("review-loop/runs/mine").worktree, root);
    cleanup = "completed";
    await finish();
  } finally {
    T3.step = step;
  }
});

test("a conflicting child id or a duplicate start by another parent cannot authorize cancellation", async () => {
  const { child } = await import("../../workflows/src/runs/runs.mjs");
  const slot = `children/epic/${key}`;
  active = { id: "foreign", workflow: "epic", key, endedAt: null, status: "running" };
  records.set(slot, { parent, workflow: "epic", key, id: "mine" });
  calls.length = 0;
  await assert.rejects(child({ run: "other", tag: "m1" }, "epic-1", "epic", key, { root }).run(), /already belongs/);
  await assert.rejects(finish(), /Cannot verify/);
  assert.deepEqual(calls, []);
  assert.equal(records.get(slot).id, "mine");
});
