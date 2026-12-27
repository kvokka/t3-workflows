// A run that starts another and waits for it: the reservation made before the start, what the waiting step shows and
// how it ends. Also what becomes of the started run when the one that waits is cancelled, and which result of a child
// counts.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { childOf } from "../support/records.mjs";
import { commands, fakeStart, records } from "../support/runtime.mjs";

const { child, finishWork, launch, pace, startNext, wavePoll } = await import("../../workflows/src/runs/runs.mjs");
const { beginExecution, endExecution, watch } = await import("../../workflows/src/engine/executions.mjs");
const { forgetAddress, openAt } = await import("../../workflows/src/engine/links.mjs");
const { childResult } = await import("../../workflows/src/runs/results.mjs");
const { LoopResult } = await import("../../workflows/src/loop/schemas.mjs");
const LOOP = "review-loop";
const waiting = { run: "w1", tag: "m1" };
const started = { id: "c1", workflow: LOOP, key: "w1/a" };
const completed = { title: "r", status: "completed", endedAt: "then" };

const steps = new Map(); // a step -> its result
beforeEach(() => {
  records.clear();
  steps.clear();
  commands.runs = {};
  T3.step = (name, _options, body) => Effect.map(body, (value) => (steps.set(name, value), value));
});

// The run `w1` waits for `c1`, which looks like `looks`, one after the other, at each read. T3 lists 500 newer runs
// before either. `cancelledAt`: the search of the cancelled runs that first finds `w1`. `reads` counts the pages with
// the waiting run and with the started one.
const wait = async (looks, { look = 20, cancelledAt, reason = "the owner stopped it", parentTag = "program-p" } = {}) => {
  const left = [...looks];
  const cancels = [];
  const reads = { parent: 0, child: 0 };
  pace.look = look;
  T3.start = fakeStart(({ name }, input, { key, unique }) => {
    assert.deepEqual([name, input, key],
      [LOOP, { project: "/o/app", task: "t", parent: { ...waiting, key: input.parent.key, branch: "epic/feature" } }, started.key]);
    assert.equal(input.parent.key, unique);
    return { runId: started.id };
  });
  T3.runs = ({ status, tag, workflow, keyPrefix, limit, before }) => Effect.sync(() => {
    if (status) assert.deepEqual([status, tag], ["cancelled", parentTag ?? waiting.tag]);
    else assert.deepEqual([workflow, keyPrefix], [LOOP, started.key]);
    if (before === undefined) return Array.from({ length: limit }, (_, i) => ({ id: `newer-${i}` }));
    assert.equal(before, "newer-499");
    if (status) return ++reads.parent >= cancelledAt ? [{ id: waiting.run, detail: reason }] : [];
    if (!steps.has("a/start")) return [];
    reads.child++;
    // `w1/ab` begins as the key of the run does, and is another.
    return [{ id: "c2", key: "w1/ab", endedAt: null }, { ...started, detail: null, endedAt: null, ...(left.length > 1 ? left.shift() : left[0]) }];
  });
  T3.cancel = (id, why) => Effect.sync(() => {
    cancels.push([id, why]);
    left.splice(0, left.length, completed);
  });
  const ended = await child({ ...waiting, ...(parentTag && { parentTag }) }, "a", LOOP, started.key,
    { project: "/o/app", task: "t", parent: { branch: "epic/feature" } }).run();
  return { ended, cancels, reads };
};

test("no run starts another one once somebody has closed its issue, and one that has started stays known", async (t) => {
  beginExecution("w1");
  t.after(() => endExecution("w1"));
  let closed = false;
  watch("w1", "https://github.com/o/shop/issues/1", Effect.sync(() => closed), () => new Error("closed"));
  const inputs = [];
  T3.start = fakeStart((_, input) => (inputs.push(input), { runId: `c${inputs.length}` }));
  const start = (name) => launch(waiting, name, LOOP, `w1/${name}`, { project: "/o/app", task: "t", parent: { branch: "main" } }).run();
  await start("a");
  assert.equal(inputs[0].parent.issue, "https://github.com/o/shop/issues/1");
  closed = true;
  await start("a");
  await assert.rejects(start("b"), /closed/);
  await assert.rejects(startNext("w1", LOOP, "w1/next", {}).run(), /closed/);
  assert.equal(inputs.length, 1);
});

test("a child is reserved before its start, so after a lost request or a lost reply the same key finds one child", async () => {
  for (const lost of ["request", "reply"]) {
    records.clear();
    const runs = [];
    let calls = 0;
    T3.runs = () => Effect.sync(() => structuredClone(runs));
    const asked = new Set();
    T3.start = fakeStart(({ name }, _, { key, unique }) => {
      assert.deepEqual(childOf(LOOP, started.key), { parent: "w1", workflow: LOOP, key: unique, id: null });
      assert.match(unique, /^w1\/a~[\w-]{36}$/);
      asked.add(unique);
      if (++calls === 1 && lost === "request") throw new Error("lost");
      // T3 takes the same workflow and key for the same run.
      if (!runs.length) runs.push({ id: started.id, workflow: name, key, ...completed });
      if (calls === 1) throw new Error("lost");
      return { runId: runs.find((r) => r.key === key).id };
    });
    const start = () => launch(waiting, "a", LOOP, started.key, { project: "/o/app", parent: { branch: "main" } }).run();
    await assert.rejects(start(), /lost/);
    await start();
    assert.equal(runs.length, 1, lost);
    assert.equal(childOf(LOOP, started.key).id, started.id);
    await start();
    assert.equal(calls, 2, "a recorded start is not repeated");
    assert.equal(asked.size, 1);
  }
});

test("the step shows each title of the started run and why it is paused, and its end frees the reservation", async () => {
  const { ended, cancels } = await wait([
    ...Array(10).fill({ title: "r1", status: "running" }),
    ...Array(3).fill({ title: "r2", status: "paused", detail: "it failed" }),
    { title: "r2", status: "stopped", endedAt: "then" },
  ]);
  assert.deepEqual(ended, { runId: "c1", outcome: "stopped" });
  assert.deepEqual(steps.get("a").split("\n"), ["title: r2", "outcome: stopped"]);
  const shown = [...steps].filter(([name]) => name.startsWith("a/out-")).map(([, text]) => text);
  assert.deepEqual(shown, ["r1", "r2 · paused: it failed"]);
  assert.deepEqual(cancels, []);
  assert.equal(childOf(LOOP, started.key), undefined);
});

test("a cancel of the run that waits cancels the started one, with its reason or else with the run that waited", async () => {
  const running = [{ title: "r1", status: "running" }];
  assert.deepEqual((await wait(running, { cancelledAt: 1 })).cancels, [["c1", "the owner stopped it"]]);
  steps.clear();
  assert.deepEqual((await wait(running, { cancelledAt: 1, reason: null, parentTag: undefined })).cancels,
    [["c1", "the run w1, which waited for it, was cancelled"]]);
});

test("only unchanged waits and pauses slow child reads, and running restores the normal interval", async () => {
  const one = { title: "r", status: "waiting", detail: "one" };
  const two = { ...one, detail: "two" };
  const paused = { ...two, status: "paused" };
  const running = { title: "r", status: "running" };
  const { reads } = await wait([one, one, two, paused, paused, running, running, completed], { look: 2 });
  assert.deepEqual(reads, { parent: 17, child: 8 });
});

test("a parent cancel between child reads interrupts the pause and checks the child before cancelling", async () => {
  const paused = { title: "r", status: "paused", detail: "held" };
  for (const ended of [false, true]) {
    steps.clear();
    const { cancels, reads } = await wait([paused, paused, ended ? completed : paused], { look: 2, cancelledAt: 3 });
    assert.equal(reads.parent, 3);
    assert.deepEqual(cancels, ended ? [] : [["c1", "the owner stopped it"]]);
  }
});

test("a wave slows only once all children wait and reads cancelled children without another wave poll", async () => {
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
    const status = { platform: "running", app: "waiting", api: "paused" }[id];
    rows.push({ workflow: name, id, title: id, key, status, endedAt: null });
    return { runId: id };
  });
  T3.runs = ({ workflow, status, keyPrefix, tag, limit, before }) => Effect.sync(() => {
    if (status) {
      assert.deepEqual([status, tag], ["cancelled", parent.tag]);
      checks++;
      return [{ id: "another" }, ...(checks >= 13 ? [{ id: parent.run, detail: "owner" }] : [])];
    }
    assert.equal(workflow, LOOP);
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
  const waits = await Effect.all(["platform", "app", "api"].map((name) =>
    launch(parent, name, LOOP, prefix + name, { project: "/o/" + name, parent: { branch: "epic/feature" } }))).run();
  const poll = await wavePoll(parent, prefix).run();
  const outcomes = await Effect.all(waits.map((one) => one(poll)), { concurrency: "unbounded" }).run();
  assert.deepEqual(outcomes.map((r) => r.outcome), ["completed", "stopped", "stopped"]);
  assert.deepEqual(stopped, [["app", "owner"], ["api", "owner"]]);
  assert.deepEqual(scans, [1, 2, 3, 4, 10, 11, 13]);
  assert.deepEqual(rechecked.sort(), [prefix + "api", prefix + "app"]);
});

test("a result counts only from a run that completed, or that stopped and says so, and only for the branch and folder it was lent", async () => {
  const passed = { disposition: "passed", outcome: "9/10", worktree: "/o/topic", branch: "topic", head: "h", score: 9, summary: "Done." };
  const stopped = { ...passed, disposition: "stopped", outcome: "PRIVATE" };
  const read = (result, outcome, branch = "topic", worktree = "/o/topic") => {
    if (result) records.set("run-results/c1", result);
    else records.delete("run-results/c1");
    return childResult({ runId: "c1", outcome }, "parent", LoopResult, branch, worktree).run();
  };
  assert.deepEqual(await read(passed, "completed"), passed);
  for (const [result, outcome] of [[passed, "cancelled"], [passed, "stopped"], [stopped, "cancelled"], [undefined, "completed"]])
    assert.equal(await read(result, outcome), null, `${result?.disposition} ${outcome}`);
  const { outcome, ...rest } = await read(stopped, "stopped");
  assert.match(outcome, /^Child run stopped\. Inspect .*run=c1/);
  // The child forgot its own address when it ended.
  openAt("parent", "https://t3.example.org");
  assert.match((await read(stopped, "stopped")).outcome, /\(https:\/\/t3\.example\.org\/workflows\?run=c1\)/);
  forgetAddress("parent");
  assert.deepEqual({ ...rest, outcome: "PRIVATE" }, stopped);
  await assert.rejects(read(passed, "completed", "other"), /Expected other from c1, found topic/);
  await assert.rejects(read(passed, "completed", "topic", "/o/other"), /Expected \/o\/other from c1, found \/o\/topic/);
  // A loop stopped before it had a place names none.
  const unplaced = { ...stopped, worktree: null, branch: null, head: null };
  assert.equal((await read(unplaced, "stopped")).branch, null);
});

test("the end of a run takes what it noted of its scripts, its sessions and the word of a person with it, and nothing of another run", async () => {
  const kept = ["scripts/w10/ci-1", "accepted/w10/1a2b", "background/w10/coder-1", "left/w10/coder-1", "looks/w10/coder-1/hints", "closed/w10"];
  // A person can have typed something else than the command from the error gives.
  for (const [key, value] of [["scripts/w1/ci-1", { logs: ["/logs/ci.log"] }], ["closed/w1", true], ["accepted/w1/1a2b", "yes"], ["background/w1/coder-1", true], ["left/w1/coder-1", { head: "a", branch: "main", dirty: 0 }], ["looks/w1/coder-1/hints", "(none)"],
    [kept[0], { logs: ["/logs/ci.log"] }], [kept[1], true], [kept[2], true], [kept[3], { head: "a", branch: "main", dirty: 0 }], [kept[4], "(none)"], [kept[5], true]]) records.set(key, value);
  await finishWork({ id: "w1", outcome: "completed" }).run();
  assert.deepEqual([...records.keys()].filter((key) => /^(?:scripts|accepted|background|left|looks|closed)\//.test(key)), kept);
});
