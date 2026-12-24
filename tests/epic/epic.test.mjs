// Worktree setup and another wave after failure, with real git and local stand-ins for GitHub and T3.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { commands, threadShow, fakeAgent, fakeStart, fakeStep, git, projectCommand, records } from "../support/runtime.mjs";
import { fakeGitHub } from "../support/github.mjs";
import { GATE, sandbox } from "../support/repos.mjs";

const { dir: tmp, repo, cleanup } = sandbox("epic-input");
after(cleanup);
const map = JSON.stringify({ repos: { root: { path: "." }, api: { path: "../api" } } });
const root = repo("root", { files: { "t3.json": GATE, "epic.json": map } });
const api = repo("api", { files: { "t3.json": GATE } });
const issue = "https://github.com/o/root/issues/1";
const thread = "thread";
const sessions = [];
const hub = fakeGitHub("https://github.com/o/root");
hub.issue(issue, { title: "build" });
// What the run wrote on GitHub since the last look, as [issue, text]. Its resume input is saved there without what is private.
const told = () => [...hub.issues.values()].flatMap(({ url, comments }) => comments.splice(0).flatMap(({ body }) => {
  if (!body.includes("<!-- input ")) return [[url, body]];
  assert.doesNotMatch(body, /feature|worktrees|planReviewers/);
  return [];
}));
commands.on = (file, args) => {
  assert.ok(file === "gh" || threadShow(file, args) || projectCommand(file, args), `unexpected ${file} ${args.join(" ")}`);
};

const plan = { title: "build", root: "", criteria: ["built"], seams: [], repos: [{ repo: "api", task: "build", done: "built", rules: [] }] };
Object.assign(T3, {
  subject: () => Effect.void,
  stop: (reason) => Effect.fail(new Error(reason)),
  agent: fakeAgent((name) => {
    sessions.push(name);
    return name === "plan-1" ? { outcome: "done", value: plan } : { outcome: "failed", reason: "PRIVATE-provider-error" };
  }),
});

const { default: epic } = await import("../../workflows/epic.mjs");
const { default: program } = await import("../../workflows/program.mjs");
const { loopsOf } = await import("../../workflows/src/epic/loops.mjs");
const { keptKey } = await import("../../workflows/src/loop/continue.mjs");
const { snapshotOf } = await import("../../workflows/src/epic/rules.mjs");
const { finishOf } = await import("../../workflows/src/epic/finish.mjs");
const run = (id, input) => epic.body({ root, issue, thread, planReviewers: [], worktrees: { root, api }, ...input }, { id }).run();
const started = []; // the input of each loop a wave started
let accepted, trial; // the rules the waves build by, and the waves of the last scenarios
const last = {};

test("limits that are no positive integers stop an epic and a program before their first step", async () => {
  const { step } = T3;
  T3.step = fakeStep((name) => assert.fail(`unexpected step before checking limits: ${name}`));
  for (const limits of [{ ciCycles: -1 }, { reviews: 0 }, { reviews: 1.5 }]) {
    await assert.rejects(epic.body({ root, issue, ...limits }, { id: "epic" }).run(), /positive integers/);
    await assert.rejects(program.body({ root, goal: "build", epic: limits }, { id: "program" }).run(), /positive integers/);
  }
  await assert.rejects(program.body({ root, goal: "build", milestones: 0 }, { id: "program" }).run(), /milestones/);
  T3.step = step;
});

test("an epic that cannot set up its worktrees stops with a report on the issue and in the thread, and no summary", async () => {
  const stopped = async (id, input, reason, prepared) => {
    await assert.rejects(run(id, input), { message: reason });
    await epic.onEnd({}, { id, outcome: "stopped" }).run();
    const result = records.get(`run-results/${id}`);
    assert.equal(result.disposition, "stopped");
    assert.equal(result.outcome, reason);
    assert.deepEqual(result.repos.map((r) => r.repo), prepared);
    const [[to, text], ...more] = told();
    assert.deepEqual([to, more], [issue, []]);
    const notice = records.get(`notifications/${thread}/${id}/notify`);
    assert.ok(notice.includes(reason));
    assert.ok(!text.includes(tmp));
    assert.match(text, /Inspect .*result.*workflows/);
    // Without a plan the outcome is the whole report: no session writes a summary.
    assert.deepEqual(sessions, []);
    assert.equal(result.summary, null);
  };

  await stopped("missing", { base: "feature" }, `the base "feature" names no commit in ${root}`, []);
  git(root, "branch", "feature");
  await stopped("partial", { base: "feature" }, `the base "feature" names no commit in ${api}`, []);
  await stopped("planned", { worktrees: { root, api: tmp } }, `${tmp} is no worktree of ${api}`, ["root"]);

  // Git can resolve the base, but cannot write the branch. The failed step stays retryable.
  writeFileSync(join(root, ".git", "refs", "heads", "epic", "locked.lock"), "");
  await assert.rejects(run("locked", { base: "main" }), /cannot lock ref/);
  assert.equal(records.has("run-results/locked"), false);
  await assert.rejects(run("nogit", { root: tmp, base: "main" }), /git rev-parse in .*not a git repository/);
  assert.equal(records.get("run-results/nogit").disposition, "stopped");
  assert.deepEqual(told().map(([to]) => to), [issue]);
  assert.match(records.get("notifications/thread/nogit/notify"), /not a git repository/);
});

test("an epic ends only on a clean branch at its rules, with a summary only of a history past the plan", async () => {
  git(root, "switch", "-qc", "epic/trial");
  const snapshot = await snapshotOf(root, "epic/trial").run();
  mkdirSync(join(root, "engineering/system"), { recursive: true });
  writeFileSync(join(root, "engineering/system/rules.md"), "New rules");
  await assert.rejects(snapshotOf(root, "epic/trial").run(), /uncommitted/);
  git(root, "add", ".");
  git(root, "commit", "-qm", "docs: commit rules");
  await assert.rejects(snapshotOf(root, "epic/trial", snapshot.head).run(), /Expected a clean/);
  await assert.rejects(snapshotOf(root, "other").run(), /Expected a clean other/);
  accepted = await snapshotOf(root, "epic/trial").run();
  await assert.rejects(finishOf({
    input: { root, thread }, id: "trial", issue, run: { id: "moved" }, branch: "epic/trial", snapshot, plan,
    prompts: { summary: "" }, log: [], places: { root: { path: root } }, last: {}, tickets: {},
  }, "passed", "passed").run(), /Expected a clean/);
  assert.ok(!records.has("run-results/moved"));
  assert.deepEqual(told(), []);
  // A history past the plan gets its summary, and a summarizer that fails leaves its public notice. A plan alone gets none.
  const ended = { input: { root, thread, push: false }, id: "trial", issue, branch: "epic/trial", snapshot: accepted, plan,
    prompts: { summary: "" }, places: { root: { path: root } }, last: {}, tickets: {} };
  await finishOf({ ...ended, run: { id: "built" }, log: ["# The plan", "# The loops of build"] }, "failed", "the loops of api did not pass").run();
  assert.deepEqual(sessions.splice(0), ["summary"]);
  assert.match(records.get("run-results/built").summary, /^\(no summary: /);
  assert.doesNotMatch(JSON.stringify([told(), records.get("run-results/built"), records.get("notifications/thread/built/notify")]), /PRIVATE-provider-error/);
  await finishOf({ ...ended, run: { id: "unbuilt" }, log: ["# The plan"] }, "stopped", "the owner ended the run").run();
  assert.deepEqual(sessions, []);
  assert.equal(records.get("run-results/unbuilt").summary, null);
  assert.match(told()[0][1], /^## The epic `trial` stopped: .*\n\nThe work is on the branch `epic\/trial`/);
});

test("a loop whose setup failed starts again from its task, and one that kept a snapshot is continued (on the rules above)", async () => {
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
});

const names = new Set(); // the steps of the waves below
test("the steps of two waves over the same repositories keep distinct names", async () => {
  T3.step = fakeStep((name, _, body) => {
    assert.ok(!names.has(name), name);
    names.add(name);
    return body;
  });
  const members = { api: { path: api }, "more-1-api": { path: root } };
  trial = await loopsOf({
    input: {}, run: { id: "other" }, id: "test", snapshot: accepted, branch: "epic/trial", plan, working: ["root", ...Object.keys(members)], repos: members, end: T3.stop,
    places: { root: { path: root }, ...members }, last, tickets: {}, log: [],
  }).run();
  await trial.wave("build", { api: "a", "more-1-api": "b" }).run();
  await trial.wave("build-more-1", { api: "c" }).run();
  for (const path of ["loop/build/more-1-api", "loop/build-more-1/api"])
    for (const suffix of ["", "/start", "/result"]) assert.ok(names.has(path + suffix));
});

test("the next wave of those gets the overview as it is, added or deleted", async () => {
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
});

test("a rule topic added after the plan stops their next wave before a loop starts", async () => {
  mkdirSync(join(root, "engineering/system/rules"));
  writeFileSync(join(root, "engineering/system/rules/api.md"), "When: API changes\nInclude a migration");
  git(root, "add", ".");
  git(root, "commit", "-qm", "docs: add binding API rule");
  await assert.rejects(trial.wave("unreviewed", { api: "d" }).run(), /Expected a clean epic\/trial/);
  last.root = { result: { head: git(root, "rev-parse", "HEAD") } };
  await assert.rejects(trial.wave("build-more-2", { api: "d" }).run(), /Shared rules changed/);
  assert.ok(!names.has("loop/build-more-2/api/start"));
});
