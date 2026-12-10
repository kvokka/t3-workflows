// What a milestone's stand decides (lib/program-stand.mjs, lib/program-stack.mjs) and what becomes of a milestone that
// fell on it (lib/program-merge.mjs), on a git repository with stack scripts of the test's own, without T3:
// `node lib/program-stand.test.mjs`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The few pieces of Effect the modules run on: an effect is a function that gives a promise.
const effect = (run) => ({ run, *[Symbol.iterator]() { return yield this; } });
const drive = async (body) => {
  const it = body();
  let next = it.next();
  while (!next.done) next = await next.value.run().then((v) => it.next(v), (e) => it.throw(e));
  return next.value;
};
globalThis.Effect = {
  gen: (body) => effect(() => drive(body)),
  promise: (run) => effect(run),
  tryPromise: ({ try: run, catch: failed }) => effect(() => run().catch((error) => { throw failed(error); })),
  succeed: (value) => effect(async () => value),
  fail: (error) => effect(async () => { throw error; }),
  flatMap: (one, next) => effect(async () => next(await one.run()).run()),
  map: (one, f) => effect(async () => f(await one.run())),
  tap: (one, next) => effect(async () => { const v = await one.run(); await next(v).run(); return v; }),
  asVoid: (one) => effect(async () => void (await one.run())),
  void: effect(async () => undefined),
};
globalThis.Option = { getOrNull: (o) => o?.value ?? null, isSome: (o) => o !== null, isNone: (o) => o === null };
globalThis.Schema = new Proxy(function () {}, { get: () => Schema, apply: () => Schema });
const store = new Map();
const entry = (key) => ({
  get: effect(async () => (store.has(key) ? { value: store.get(key) } : null)),
  set: (value) => effect(async () => store.set(key, value)),
  delete: effect(async () => store.delete(key)),
});
let steps = new Set(); // the names of a run's steps, each used once
const step = (name, _, body) => effect(async () => (assert.ok(!steps.has(name), `two steps ${name}`), steps.add(name), body.run()));
step.try = (name, _, body) => step(name, _, effect(() => body.run().then((value) => ({ outcome: "done", value }), (e) => ({ outcome: "failed", reason: e.message }))));
let qa = []; // the checks QA gives
let loops = {}; // a loop by its step: what it does in the repository, and whether it passes
let started = {}; // the input each was started with
globalThis.T3 = {
  step,
  agent: { try: () => effect(async () => ({ outcome: "done", value: { checks: qa, report: "" } })) },
  title: () => Effect.void,
  runs: ({ workflow }) => Effect.succeed(workflow === "review-loop" ? [{ id: "b4", key: "p/m4", workflow }] : []),
  wait: () => effect(async () => ({ value: { outcome: "completed" } })),
  start: (_, input, { key }) =>
    effect(async () => {
      const name = key.split("/").at(-1);
      started[name] = input;
      const passed = loops[name]();
      store.set(`run-results/${name}`, { disposition: passed ? "passed" : "stopped", outcome: "its end", summary: "" });
      return { runId: name };
    }),
  store: { entry, entries: (prefix) => effect(async () => [...store].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value }))) },
};
const { checkOf, verdictOf } = await import("./program-stand.mjs");
const { bare, stopStands } = await import("./program-stack.mjs");
const { settle } = await import("./program-merge.mjs");
const { resumeOf } = await import("./program-resume.mjs");

const states = (...all) => all.map((state) => ({ expected: "e", state, seen: "s", shot: "" }));
assert.equal(verdictOf(states("pass", "pass")), "pass");
assert.equal(verdictOf(states("pass", "blocked", "fail")), "fail");
assert.equal(verdictOf(states("pass", "blocked")), "blocked");
assert.equal(verdictOf([]), "blocked");

const root = mkdtempSync(join(tmpdir(), "program-stand-"));
const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const commit = (file, text) => (writeFileSync(join(root, file), text), git("add", "-A"), git("commit", "-qm", file), git("rev-parse", "HEAD"));
const scripts = (all) => commit("t3.json", JSON.stringify({ scripts: Object.entries(all).map(([name, command]) => ({ name, command })) }));
const id = root.split("-").at(-1); // names the files the stands leave in the temporary folder
// A run's context for milestone `n`, its branch checked out with the stack scripts `all`, and the build it ended with.
const run = (n, milestone, all) => {
  steps = new Set();
  started = {};
  git("switch", "-q", "program/p");
  git("switch", "-qc", `milestone/${id}-m${n}`);
  const head = scripts({ ...all, m: `${n}` });
  const prompts = { qa: "", e2e: "", "e2e-red": "", "stand-red": "" };
  const c = { input: { root }, run: { id: `run${n}` }, id: "p", n, m: `m${n}`, headline: "h", issue: null, ticket: null, setup: { places: { root }, repos: {} }, milestone: { task: "", ...milestone }, prompts, shows: [], heads: [] };
  return { c, stored: { disposition: "passed", outcome: "built", branch: `milestone/${id}-m${n}`, repos: [{ repo: "root", path: root, worktree: root, head }], summary: "" } };
};
const check = ({ c, stored }, build) => checkOf(c, { runId: "b" }, stored, build).run();

try {
  git("init", "-q", "-b", "program/p");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  commit("f", "0");

  // A root without `stack-up`: the tests to write are written, and QA asked for is a milestone not checked.
  loops = { "e2e-write-1": () => true };
  let at = run(1, { qa: true, e2e: { write: "a test", run: [] } }, {});
  let end = await check(at);
  assert.ok("e2e-write-1" in started);
  assert.match(end.blocked, /stack-up/);
  at = run(2, { e2e: { write: "a test", run: [] } }, {});
  loops = { "e2e-write-2": () => true };
  end = await check(at);
  assert.deepEqual([end.failed, end.blocked], [false, null]);

  // A repair of the tests that did not pass its review is not run on the stand: the milestone is built again, and the
  // tests are reviewed from where that repair began before they run.
  let before;
  loops = {
    "e2e-write-3": () => true,
    "e2e-fix-3-1": () => ((before = git("rev-parse", "HEAD")), commit("green", "1"), false),
    "e2e-write-3-2": () => true,
  };
  at = run(3, { e2e: { write: "a test", run: ["a"] } }, { "stack-up": "true", "stack-down": "true", "stack-e2e": "test -e green #" });
  let builds = 0;
  end = await check(at, (_, __, last) => effect(async () => (builds++, last)));
  assert.equal(builds, 1);
  assert.ok(!steps.has("e2e-3-1-again"));
  assert.equal(started["e2e-write-3-2"].base, before);
  assert.deepEqual([end.failed, end.blocked], [false, null]);

  // The stand's record goes only when the stand stopped, and one that did not is told.
  const held = () => [...store.keys()].filter((key) => key.startsWith("stands/run3"));
  assert.equal(held().length, 1);
  store.get(held()[0]).down = "echo why; exit 3";
  assert.match((await stopStands("run3").run()).said, /did not stop: .* exited 3: why/);
  store.get(held()[0]).down = null;
  assert.match((await stopStands("run3").run()).said, /no script named stack-down/);
  store.get(held()[0]).down = "true";
  assert.equal((await stopStands("run3").run()).stopped, true);
  assert.deepEqual([held().length, await stopStands("run3").run()], [0, null]);

  // The line a loop is given runs a command as the stand does, without the variables of its own shell.
  process.env.ONLY_HERE = "1";
  const stand = { env: { PATH: process.env.PATH, EPIC_ID: "it's" } };
  assert.equal(execFileSync("sh", ["-c", `${bare(stand)} 'echo "$EPIC_ID" "\${ONLY_HERE-none}" "$@"' sh 'a b'`], { encoding: "utf8" }), "it's none a b\n");

  // The first milestone that falls on its stand is merged unasked; the next one that does goes to the owner.
  const asked = [];
  const settled = async (n, checks) => {
    at = run(n, { qa: true }, { "stack-up": "true", "stack-down": n === 4 ? "exit 3" : "true" });
    qa = checks;
    end = await check({ ...at, stored: { ...at.stored, rest: "a part" } });
    return settle({
      ...at.c, branch: "program/p", read: {}, where: "", stored: end.stored, passed: !end.failed && !end.blocked, fell: end.failed || end.blocked !== null,
      blocked: end.blocked, round: 0, shown: end.shown, outcome: "its outcome", publish: () => Effect.succeed(""), status: () => Effect.void,
      asking: (name, spec) => effect(async () => (asked.push([name, spec.data.question]), { value: { choice: "drop" } })),
    }).run();
  };
  assert.equal((await settled(4, states("fail"))).choice, "merge");
  assert.deepEqual(asked, []);
  assert.equal(git("rev-parse", "program/p"), git("rev-parse", `milestone/${id}-m4`));
  assert.equal(store.get("program/p/m4"), "merged");
  assert.equal(store.get("program/p/fell").milestone, 4);
  assert.match(store.get("program/p/fell").seen, /falls short[^]*did not stop/);
  assert.deepEqual(at.c.heads.slice(-1), ["⚠️ The stand 4 did not stop"]);
  // A run that goes on with the program tells its architect so too.
  store.set("run-results/b4", { disposition: "passed", outcome: "built", branch: "b", worktree: root, head: "h", summary: "" });
  const resumed = await resumeOf("p", "program/p", root, undefined, null, []).run();
  assert.equal(resumed.milestone, 5);
  assert.match(resumed.report, /^Milestone 4: its outcome\. [^]*What its stand showed:[^]*falls short/);
  assert.equal((await settled(5, [])).choice, "drop");
  assert.equal(asked[0][0], "owner-merge-5");
  assert.match(asked[0][1], /could not be checked: QA made no check[^]*The stand of milestone 4/);
  assert.deepEqual([store.get("program/p/m5"), store.get("program/p/fell").milestone], ["dropped", 5]);
  // One that holds in between is merged, and the count begins anew.
  assert.equal((await settled(6, states("pass"))).choice, "merge");
  assert.equal((await settled(7, states("blocked"))).choice, "merge");
  assert.equal(asked.length, 1);
} finally {
  rmSync(root, { recursive: true });
  for (const n of [3, 4, 5, 6, 7]) {
    const left = join(tmpdir(), `stand-${id}-m${n}`);
    if (existsSync(left)) rmSync(left, { recursive: true });
  }
}
console.log("ok");
