// A run started and waited for (`child` of lib/runs.mjs): what its step shows, how it ends, and what becomes of it when
// the run that waits is cancelled. Without T3: `node lib/child.test.mjs`.
import assert from "node:assert/strict";
import test from "node:test";
import { fakeStart } from "../support/runtime.mjs";

const steps = new Map(); // a step -> its result
const waited = { run: "w1", tag: "m1" };
const run = { id: "c1", workflow: "review-loop", key: "w1/a" };
let looks; // the started run at each look
let stopped; // whether the run that waits is cancelled
let reason;
let parentTag;
let cancels;
let parents, children;
Object.assign(T3, {
  step: (name, _options, body) => Effect.map(body, (value) => (steps.set(name, value), value)),
  start: fakeStart(({ name }, input, { key }) => {
    assert.deepEqual([name, input, key], [run.workflow, { project: "/o/app", task: "t", waited: { ...waited, key } }, run.key]);
    return { runId: run.id };
  }),
  runs: ({ status, tag, workflow, keyPrefix, limit, before }) =>
    Effect.sync(() => {
      if (status) assert.deepEqual([status, tag], ["cancelled", parentTag ?? waited.tag]);
      else assert.deepEqual([workflow, keyPrefix], [run.workflow, run.key]);
      if (before === undefined) return Array.from({ length: limit }, (_, i) => ({ id: `newer-${i}` }));
      assert.equal(before, "newer-499");
      if (status) {
        parents++;
        return stopped && parents >= stopped ? [{ id: "w1", detail: reason }] : [];
      }
      if (!steps.has("a/start")) return [];
      children++;
      // `w1/ab` begins as the key of the run does, and is another.
      return [{ id: "c2", key: "w1/ab", endedAt: null }, { ...run, detail: null, endedAt: null, ...(looks.length > 1 ? looks.shift() : looks[0]) }];
    }),
  cancel: (id, reason) => Effect.sync(() => { cancels.push([id, reason]); looks = [{ title: "r1", status: "completed", endedAt: "then" }]; }),
});
const { child, pace } = await import("../../workflows/src/runs/runs.mjs");
const wait = (look = 20) => (pace.look = look, child({ ...waited, parentTag }, "a", run.workflow, run.key, { project: "/o/app", task: "t" }).run());
const begin = (...all) => (steps.clear(), (parentTag = "program-p"), (looks = all), (parents = children = stopped = 0), (reason = "the owner stopped it"), (cancels = []));

test("the step shows each title of the started run and why it is paused", async () => {
  const held = (look) => Array(10).fill(look);
  begin(...held({ title: "r1", status: "running" }), ...Array(3).fill({ title: "r2", status: "paused", detail: "it failed" }), { title: "r2", status: "stopped", endedAt: "then" });
  assert.deepEqual(await wait(), { runId: "c1", outcome: "stopped" });
  assert.deepEqual(steps.get("a").split("\n"), ["title: r2", "outcome: stopped"]);
  const shown = [...steps].filter(([name]) => name.startsWith("a/out-")).map(([, text]) => text);
  assert.deepEqual(shown, ["r1", "r2 · paused: it failed"]);
  assert.deepEqual(cancels, []);
});

test("a cancel of the run that waits cancels the started one, with its reason", async () => {
  begin({ title: "r1", status: "running" });
  stopped = 1;
  await wait();
  assert.deepEqual(cancels, [["c1", "the owner stopped it"]]);
});

test("a cancel without a reason identifies the run that waited", async () => {
  begin({ title: "r1", status: "running" });
  stopped = 1;
  reason = null;
  parentTag = undefined;
  await wait();
  assert.deepEqual(cancels, [["c1", "the run w1, which waited for it, was cancelled"]]);
});

test("only unchanged waits and pauses slow child reads, and running restores the normal interval", async () => {
  const waiting = { title: "r", status: "waiting", detail: "one" };
  const changed = { ...waiting, detail: "two" };
  const paused = { ...changed, status: "paused" };
  const running = { title: "r", status: "running" };
  begin(waiting, waiting, changed, paused, paused, running, running, { title: "r", status: "completed", endedAt: "then" });
  await wait(2);
  assert.deepEqual([parents, children], [17, 8]);
});

test("a parent cancel between child reads interrupts the pause and checks the child before cancelling", async () => {
  const paused = { title: "r", status: "paused", detail: "held" };
  for (const ended of [false, true]) {
    begin(paused, paused, ended ? { title: "r", status: "completed", endedAt: "then" } : paused);
    stopped = 3;
    await wait(2);
    assert.equal(parents, 3);
    assert.deepEqual(cancels, ended ? [] : [["c1", reason]]);
  }
});

test("a wave slows only once all children wait and reads cancelled children without another wave poll", async () => {
  const { launch, wavePoll } = await import("../../workflows/src/runs/runs.mjs");
  const prefix = "epic/build/";
  const parent = { run: "epic", tag: "m1" };
  const rows = [];
  const stopped = [];
  const rechecked = [];
  const scans = [];
  let checks = 0;
  pace.look = 5;
  T3.start = fakeStart(({ name }, _, { key }) => {
    const id = key.slice(prefix.length);
    const status = { root: "running", app: "waiting", api: "paused" }[id];
    rows.push({ workflow: name, id, title: id, key, status, endedAt: null });
    return { runId: id };
  });
  T3.runs = ({ workflow, status, keyPrefix, tag, limit, before }) => Effect.sync(() => {
    if (status) {
      assert.deepEqual([status, tag], ["cancelled", parent.tag]);
      checks++;
      return [{ id: "another" }, ...(checks >= 13 ? [{ id: parent.run, detail: "owner" }] : [])];
    }
    assert.equal(workflow, "review-loop");
    if (keyPrefix !== prefix) {
      if (stopped.length) rechecked.push(keyPrefix);
      return rows.filter((r) => r.key.startsWith(keyPrefix));
    }
    if (!before) {
      scans.push(checks);
      return Array.from({ length: limit }, (_, i) => ({ id: `other-${i}` }));
    }
    assert.equal(before, "other-499");
    if (checks === 3) rows[0].status = "waiting";
    if (checks === 10) rows[1].detail = "new question";
    if (checks >= 13) Object.assign(rows[0], { status: "completed", endedAt: "now" });
    return structuredClone(rows);
  });
  T3.cancel = (id, reason) => Effect.sync(() => {
    stopped.push([id, reason]);
    Object.assign(rows.find((r) => r.id === id), { status: "stopped", endedAt: "then" });
  });
  const waits = await Effect.all(["root", "app", "api"].map((name) =>
    launch(parent, name, "review-loop", prefix + name, { project: "/o/" + name }))).run();
  const poll = await wavePoll(parent, prefix).run();
  const outcomes = await Effect.all(waits.map((wait) => wait(poll)), { concurrency: "unbounded" }).run();
  assert.deepEqual(outcomes.map((r) => r.outcome), ["completed", "stopped", "stopped"]);
  assert.deepEqual(stopped, [["app", "owner"], ["api", "owner"]]);
  assert.deepEqual(scans, [1, 2, 3, 4, 10, 11, 13]);
  assert.deepEqual(rechecked.sort(), [prefix + "api", prefix + "app"]);
});
