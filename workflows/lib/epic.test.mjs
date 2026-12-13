// Worktree setup and another wave after failure, with real git and local stand-ins for GitHub and T3.
import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { threadShow, fakeAgent, fakeStart, fakeAge, fakeStep, git, projectCommand, records } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "epic-input-"));
const root = join(tmp, "o", "root");
const api = join(tmp, "o", "api");
const issue = "https://example.org/root/issues/1";
const thread = "thread";
const told = [];
const execFile = childProcess.execFile;
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (threadShow(file, args)) return execFile(file, args, options, done);
  if (file === "age" || file === "ssh-keygen") return fakeAge(file, args, done);
  if (projectCommand(file, args)) return execFile(file, args, options, done);
  if (file === "gh" && args.join(" ").includes("url title body viewerDidAuthor"))
    return done(null, JSON.stringify({ data: { resource: { url: issue, title: "build", body: "", viewerDidAuthor: false } } }), "");
  if (file === "gh" && args[0] === "api") return done(null, JSON.stringify({ data: { resource: { comments: { pageInfo: { hasNextPage: false }, nodes: [] } } } }), "");
  if (file === "gh" && args[1] === "comment" && args.at(-1).includes("<!-- input ")) {
    assert.doesNotMatch(args.at(-1), /feature|worktrees|planReviewers/);
    return done(null, "saved", "");
  }
  if (file === "gh" && args[1] === "comment") told.push([args[2], args.at(-1)]);
  else throw new Error(`unexpected ${file} ${args.join(" ")}`);
  done(null, "", "");
});
syncBuiltinESMExports();

const plan = { title: "build", root: "", criteria: ["built"], seams: [], repos: [{ repo: "api", task: "build", done: "built", rules: [] }] };
Object.assign(T3, {
  subject: () => Effect.void,
  stop: (reason) => Effect.fail(new Error(reason)),
  agent: fakeAgent((name) => name === "plan-1" ? { outcome: "done", value: plan } : { outcome: "failed", reason: "PRIVATE-provider-error" }),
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
    assert.deepEqual(told.map(([to]) => to), [issue]);
    const notice = records.get(`notifications/${thread}/${id}/notify`);
    assert.ok(notice.includes(reason));
    assert.ok(!told[0][1].includes(tmp));
    assert.match(told[0][1], /Inspect .*result.*workflows/);
    assert.doesNotMatch(JSON.stringify([told.splice(0), notice]), /PRIVATE-provider-error/);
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
  assert.deepEqual(told.splice(0).map(([to]) => to), [issue]);
  assert.match(records.get("notifications/thread/nogit/notify"), /not a git repository/);

  // The first setup fails. A retry leaves a snapshot but no result. The next setup fails again.
  const { loopsOf } = await import("./epic-loops.mjs");
  const { keptKey } = await import("./review-loop-continue.mjs");
  const started = [];
  const reasons = ["use blue", "add white", "drop red"];
  const runs = [];
  T3.runs = ({ keyPrefix }) => Effect.sync(() => runs.filter((r) => r.key.startsWith(keyPrefix)));
  T3.start = fakeStart(({ name: workflow }, input, { key }) => {
    started.push(input);
    const runId = `attempt-${started.length}`;
    runs.push({ id: runId, workflow, key, title: "Build", status: started.length === 4 ? "completed" : "stopped", endedAt: "then" });
    if (started.length === 2) records.set(keptKey(runId), {
      task: input.task, begun: input.begun, base: input.base, worktree: api, common: join(api, ".git"), branch: "epic/trial",
      history: [], evidence: [], feedback: "", gaps: [], answers: [], round: 1,
    });
    else records.set(`run-results/${runId}`, {
      worktree: input.worktree, branch: "epic/trial", head: git(input.worktree, "rev-parse", "HEAD"), score: null, summary: null,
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
  const begun = { common: "owner decision", repos: { api: "API report", root: "root report" } };
  const { wave, settle } = await loopsOf({
    input: { begun }, run: { id: "parent" }, id: "trial", snapshot: accepted, branch: "epic/trial", plan, working: ["api"], repos: { api: { path: api } },
    places: { root: { path: root }, api: { path: api, base: "initial" } }, last: {}, tickets: {}, log: [],
    owner: () => Effect.succeed(reasons.length ? { value: { choice: "more", reason: reasons.shift() } } : null),
  }).run();
  await settle("build", await wave("build", { api: "paint" }).run()).run();
  assert.equal(started.length, 4);
  assert.match(started[0].begun, /owner decision.*API report/s);
  assert.doesNotMatch(started[0].begun, /root report/);
  assert.deepEqual(started.map((s) => s.begun), [started[0].begun, started[0].begun, undefined, undefined]);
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
  const last = {};
  const trial = await loopsOf({
    input: {}, run: { id: "other" }, id: "test", snapshot: accepted, branch: "epic/trial", plan, working: ["root", ...Object.keys(members)], repos: members, end: T3.stop,
    places: { root: { path: root }, ...members }, last, tickets: {}, log: [],
  }).run();
  await trial.wave("build", { api: "a", "more-1-api": "b" }).run();
  await trial.wave("build-more-1", { api: "c" }).run();
  for (const path of ["loop/build/more-1-api", "loop/build-more-1/api"])
    for (const suffix of ["", "/start", "/result"]) assert.ok(names.has(path + suffix));

  // Journal an overview only when it changes. Its deletion must also reach the next brief.
  const overview = join(root, "engineering/system/overview.md");
  for (const text of ["New overview", null]) {
    if (text) writeFileSync(overview, text);
    else rmSync(overview);
    git(root, "add", ".");
    git(root, "commit", "-qm", "docs: change overview");
    last.root = { result: { head: git(root, "rev-parse", "HEAD") } };
    await trial.wave(text ? "add-overview" : "remove-overview", { api: "read" }).run();
    assert.equal(started.at(-1).epic.rules.includes("New overview"), !!text);
    assert.match(started.at(-1).epic.rules, /New rules/);
  }

  // A topic that now applies changes the obligations even if the old plan never named it.
  mkdirSync(join(root, "engineering/system/rules"));
  writeFileSync(join(root, "engineering/system/rules/api.md"), "When: API changes\nInclude a migration");
  git(root, "add", ".");
  git(root, "commit", "-qm", "docs: add binding API rule");
  await assert.rejects(trial.wave("unreviewed", { api: "d" }).run(), /Expected a clean epic\/trial/);
  last.root = { result: { head: git(root, "rev-parse", "HEAD") } };
  await assert.rejects(trial.wave("build-more-2", { api: "d" }).run(), /Shared rules changed/);
  assert.ok(!names.has("loop/build-more-2/api/start"));
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(tmp, { recursive: true, force: true });
}
