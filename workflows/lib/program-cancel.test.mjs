// Interrupt the real milestone start, before its waiting step can forward cancellation.
import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fakeStep, records } from "./test-runtime.mjs";

const tmp = process.env.HOME = mkdtempSync(join(tmpdir(), "cancel-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
const root = join(tmp, "o", "product");
mkdirSync(root, { recursive: true });
const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
git("init", "-qb", "program/p");
git("-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "--allow-empty", "-qm", "test: begin");

const parent = "full-run";
const key = "p/m1";
const input = { root, program: "p", goal: "Buy" };
const calls = [];
let active, cleanup, lost;
const { execFile } = childProcess;
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (file === "git") return execFile(file, args, options, done);
  assert.deepEqual([file, ...args], ["t3", "workflow", "show", active.id, "--json"]);
  calls.push(cleanup);
  done(null, JSON.stringify({ run: active, steps: [{ name: "onEnd", status: cleanup }] }), "");
});
syncBuiltinESMExports();

Object.assign(T3, {
  step: fakeStep((name, _, body) => /^(loop|epic)-1$/.test(name) ? Effect.fail(new Error("wait interrupted")) : body),
  start: ({ name: workflow }, { waited }, options) => Effect.sync(() => {
    assert.equal(waited.run, parent);
    assert.equal(options.key, key);
    active = { id: "mine", workflow, key, endedAt: null, status: "running" };
    if (lost) throw new Error("reply lost");
    return { runId: active.id };
  }),
  runs: ({ workflow, keyPrefix }) => Effect.sync(() => {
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
const { buildOf } = await import("./program-build.mjs");
const { default: program } = await import("../program.mjs");
const finish = () => program.onEnd(input, { id: parent, outcome: "cancelled" }).run();

for (const workflow of ["epic", "review-loop"]) {
  test(`cancel after starting ${workflow} waits for its cleanup and leaves a parallel attempt alone`, async () => {
    for (lost of [false, true]) {
      active = undefined;
      calls.length = 0;
      const start = buildOf({
        input, run: { id: parent }, id: "p", n: 1, m: "m1", branch: "program/p",
        setup: { loop: workflow === "review-loop", worktree: root, places: { root } },
        milestone: { task: "Pay", title: "Buy" }, prompts: { task: "{{task}}" },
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
  const { child } = await import("./shell.mjs");
  active = { id: "earlier", workflow: "epic", key, endedAt: null, status: "running" };
  calls.length = 0;
  await assert.rejects(child({ run: parent, tag: "m1" }, "epic-1", "epic", key, {}).run(), /already run earlier/);
  assert.equal(records.has(`children/epic/${key}`), false);
  await finish();
  assert.deepEqual(calls, []);
  assert.equal(active.id, "earlier");
});

test("a replay after the start reply was lost can recover the same run", async () => {
  const { child } = await import("./shell.mjs");
  const start = () => child({ run: parent, tag: "m1" }, "epic-1", "epic", key, {}).run();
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

test("a conflicting child id or a duplicate start by another parent cannot authorize cancellation", async () => {
  const { child } = await import("./shell.mjs");
  const slot = `children/epic/${key}`;
  active = { id: "foreign", workflow: "epic", key, endedAt: null, status: "running" };
  records.set(slot, { parent, workflow: "epic", key, id: "mine" });
  calls.length = 0;
  await assert.rejects(child({ run: "other", tag: "m1" }, "epic-1", "epic", key, {}).run(), /already belongs/);
  await assert.rejects(finish(), /Cannot verify/);
  assert.deepEqual(calls, []);
  assert.equal(records.get(slot).id, "mine");
});
