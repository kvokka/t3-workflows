// Worktree setup and another wave after failure, with real git and local stand-ins for GitHub and T3.
import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { git, fakeAge, fakeStep, records } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "epic-input-"));
const root = join(tmp, "o", "root");
const api = join(tmp, "o", "api");
const issue = "https://example.org/root/issues/1";
const thread = "thread";
const told = [];
const execFile = childProcess.execFile;
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (file === "age" || file === "ssh-keygen") return fakeAge(file, args, done);
  if (file === "git") return execFile(file, args, options, done);
  if (file === "gh" && args.join(" ").includes("url title body viewerDidAuthor"))
    return done(null, JSON.stringify({ data: { resource: { url: issue, title: "build", body: "", viewerDidAuthor: false } } }), "");
  if (file === "gh" && args[0] === "api") return done(null, JSON.stringify({ data: { resource: { comments: { pageInfo: { hasNextPage: false }, nodes: [] } } } }), "");
  if (file === "gh" && args[1] === "comment" && args.at(-1).includes("<!-- input ")) {
    assert.doesNotMatch(args.at(-1), /feature|worktrees|planReviewers/);
    return done(null, "saved", "");
  }
  if (file === "gh" && args[1] === "comment") told.push([args[2], args.at(-1)]);
  else if (file === "t3" && args[1] === "send") told.push([args[2], args[3]]);
  else throw new Error(`unexpected ${file} ${args.join(" ")}`);
  done(null, "", "");
});
syncBuiltinESMExports();

const plan = { title: "build", root: "", criteria: ["built"], seams: [], repos: [{ repo: "api", task: "build", done: "built", rules: [] }] };
Object.assign(T3, {
  subject: () => Effect.void,
  stop: (reason) => Effect.fail(new Error(reason)),
  agent: { try: (name) => Effect.succeed(name === "plan-1" ? { outcome: "done", value: plan } : { outcome: "failed", reason: "PRIVATE-provider-error" }) },
});

try {
  const { default: epic } = await import("../epic.mjs");
  const { default: program } = await import("../program.mjs");
  const { step } = T3;
  T3.step = fakeStep((name) => assert.fail(`unexpected step before checking limits: ${name}`));
  for (const limits of [{ ciCycles: -1 }, { reviews: 0 }, { reviews: 1.5 }]) {
    await assert.rejects(epic.body({ root, issue, ...limits }, { id: "epic" }).run(), /positive integers/);
    await assert.rejects(program.body({ root, goal: "build", epic: limits }, { id: "program" }).run(), /positive integers/);
  }
  await assert.rejects(program.body({ root, goal: "build", milestones: 0 }, { id: "program" }).run(), /milestones/);
  T3.step = step;
  for (const cwd of [root, api]) {
    mkdirSync(cwd, { recursive: true });
    const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
    git("init", "-qb", "main");
    git("config", "core.hooksPath", "/dev/null");
    writeFileSync(join(cwd, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
    git("add", "t3.json");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-qm", "project");
  }
  writeFileSync(join(root, "epic.json"), JSON.stringify({ repos: { root: { path: "." }, api: { path: "../api" } } }));
  execFileSync("git", ["add", "epic.json"], { cwd: root });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "map"], { cwd: root });
  const run = (id, input) => epic.body({ root, issue, thread, planReviewers: [], worktrees: { root, api }, ...input }, { id }).run();
  const stopped = async (id, input, reason, prepared) => {
    await assert.rejects(run(id, input), { message: reason });
    await epic.onEnd({}, { id, outcome: "stopped" }).run();
    const result = records.get(`run-results/${id}`);
    assert.equal(result.disposition, "stopped");
    assert.equal(result.outcome, reason);
    assert.deepEqual(result.repos.map((r) => r.repo), prepared);
    assert.deepEqual(told.map(([to]) => to), [issue, thread]);
    for (const [, message] of told.splice(0)) {
      assert.ok(message.includes(reason));
      assert.doesNotMatch(message, /PRIVATE-provider-error/);
    }
  };

  await stopped("missing", { base: "feature" }, `the base "feature" names no commit in ${root}`, []);
  execFileSync("git", ["branch", "feature"], { cwd: root });
  await stopped("partial", { base: "feature" }, `the base "feature" names no commit in ${api}`, []);
  await stopped("planned", { worktrees: { root, api: tmp } }, `${tmp} is no worktree of ${api}`, ["root"]);

  // Git can resolve the base, but cannot write the branch. The failed step stays retryable.
  writeFileSync(join(root, ".git", "refs", "heads", "epic", "locked.lock"), "");
  await assert.rejects(run("locked", { base: "main" }), /cannot lock ref/);
  assert.equal(records.has("run-results/locked"), false);
  await assert.rejects(run("nogit", { root: tmp, base: "main" }), /git rev-parse in .*not a git repository/);
  assert.equal(records.get("run-results/nogit").disposition, "stopped");
  assert.deepEqual(told.splice(0).map(([to]) => to), [issue, thread]);

  // The first setup fails. A retry leaves a snapshot but no result. The next setup fails again.
  const { loopsOf } = await import("./epic-loops.mjs");
  const { keptKey } = await import("./review-loop-continue.mjs");
  const started = [];
  const reasons = ["use blue", "add white", "drop red"];
  const runs = [];
  T3.runs = ({ keyPrefix }) => Effect.sync(() => runs.filter((r) => r.key.startsWith(keyPrefix)));
  T3.start = ({ name: workflow }, input, { key }) => Effect.sync(() => {
    started.push(input);
    const runId = `attempt-${started.length}`;
    runs.push({ id: runId, workflow, key, title: "Build", status: started.length === 4 ? "completed" : "stopped", endedAt: "then" });
    if (started.length === 2) records.set(keptKey(runId), {
      task: input.task, base: input.base, worktree: api, common: join(api, ".git"), branch: "epic/trial",
      history: [], evidence: [], feedback: "", gaps: [], answers: [], round: 1,
    });
    else records.set(`run-results/${runId}`, {
      worktree: api, branch: "epic/trial", head: git(api, "rev-parse", "HEAD"), score: null, summary: null,
      ...(started.length === 4
      ? { disposition: "passed", outcome: "passed" } : { disposition: "stopped", outcome: "setup failed" }),
    });
    return { runId };
  });
  git(root, "switch", "-qc", "epic/trial");
  const { snapshotOf } = await import("./epic-rules.mjs");
  const snapshot = await snapshotOf(root, "epic/trial").run();
  mkdirSync(join(root, "engineering/system"), { recursive: true });
  writeFileSync(join(root, "engineering/system/rules.md"), "New rules");
  await assert.rejects(snapshotOf(root, "epic/trial").run(), /uncommitted/);
  git(root, "add", ".");
  git(root, "commit", "-qm", "docs: commit rules");
  await assert.rejects(snapshotOf(root, "epic/trial", snapshot.head).run(), /Expected a clean/);
  await assert.rejects(snapshotOf(root, "other").run(), /Expected a clean other/);
  const accepted = await snapshotOf(root, "epic/trial").run();
  const { finishOf } = await import("./epic-finish.mjs");
  await assert.rejects(finishOf({
    input: { root, thread }, id: "trial", issue, run: { id: "moved" }, branch: "epic/trial", snapshot, plan,
    prompts: { summary: "" }, log: [], places: { root: { path: root } }, last: {}, tickets: {},
  }, "passed", "passed").run(), /Expected a clean/);
  assert.ok(!records.has("run-results/moved"));
  assert.deepEqual(told, []);
  const { wave, settle } = await loopsOf({
    input: {}, run: { id: "parent" }, id: "trial", snapshot: accepted, branch: "epic/trial", plan, working: ["api"], repos: { api: { path: api } },
    places: { root: { path: root }, api: { path: api, base: "initial" } }, last: {}, tickets: {}, log: [],
    owner: () => Effect.succeed(reasons.length ? { value: { choice: "more", reason: reasons.shift() } } : null),
  }).run();
  await settle("build", await wave("build", { api: "paint" }).run()).run();
  assert.equal(started.length, 4);
  assert.equal(started[0].epic.rootHead, accepted.head);
  assert.match(started[0].epic.rules, /New rules/);
  assert.deepEqual(started[0].epic.working, ["api"]);
  assert.equal(started[1].continue, undefined);
  assert.equal(started[1].base, "initial");
  assert.equal(started[1].task, "paint");
  assert.deepEqual(started[1].followUps, [{ source: "owner", text: "use blue" }]);
  assert.equal(started[2].continue, "attempt-2");
  assert.deepEqual(started[2].followUps, [{ source: "owner", text: "add white" }]);
  assert.equal(started[3].continue, "attempt-2");
  assert.equal(started[3].base, undefined);
  assert.deepEqual(started[3].followUps, ["add white", "drop red"].map((text) => ({ source: "owner", text })));

  const names = new Set();
  T3.step = fakeStep((name, _, body) => {
    assert.ok(!names.has(name), name);
    names.add(name);
    return body;
  });
  const members = { api: { path: api }, "more-1-api": { path: root } };
  const trial = await loopsOf({
    input: {}, run: { id: "other" }, id: "test", snapshot: accepted, branch: "epic/trial", plan, working: Object.keys(members), repos: members,
    places: { root: { path: root }, ...members }, last: {}, tickets: {}, log: [],
  }).run();
  await trial.wave("build", { api: "a", "more-1-api": "b" }).run();
  await trial.wave("build-more-1", { api: "c" }).run();
  for (const path of ["loop/build/more-1-api", "loop/build-more-1/api"])
    for (const suffix of ["", "/start", "/result"]) assert.ok(names.has(path + suffix));
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(tmp, { recursive: true, force: true });
}
