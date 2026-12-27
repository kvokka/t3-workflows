// What the sessions of a loop are told: with the real prompts, results, board and git, and scripted agents.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { keepSettings, plain } from "../support/records.mjs";
import { GATE, sandbox } from "../support/repos.mjs";
import { commands, fakeAgent, fakeStep, git, records, validate } from "../support/runtime.mjs";

const { dir: tmp, repo, cleanup } = sandbox("loop-follow");
after(cleanup);
process.env.TMPDIR = tmp;
const project = repo("web", { files: { "t3.json": GATE } });
const issue = "https://github.com/o/web/issues/1";
const hub = fakeGitHub("https://github.com/o/web");
commands.runs.issue = { steps: [] };
const base = git(project, "rev-parse", "HEAD");
const setup = { base, worktree: project, project, common: join(project, ".git"), branch: "main" };
const prior = {
  ...setup, task: "Paint", round: 4, ended: "stopped", answers: ["Keep pink"], feedback: "trace.log",
  history: ["large old report", "### Round 3, review: 6/10\nfix blue", "unsummarized"],
  summarized: { text: "previous summary", through: 2, run: "first" }, evidence: ["trace.log"], gaps: [],
};
const { step } = T3;
T3.step = fakeStep((name, opts, body) => {
  if (name === "inherit") return Effect.succeed({ outcome: "done", value: prior });
  if (name.startsWith("handoff/")) return Effect.succeed(true);
  if (name === "setup") {
    const at = { branch: "main", head: git(project, "rev-parse", "HEAD"), dirty: 0 };
    const { project: _, ...place } = setup;
    records.set(`review-loop/runs/${current}`, { ...place, at, task: "", history: [], gaps: [], evidence: [], feedback: "", answers: [], round: 0 });
    return Effect.succeed({ outcome: "done", value: { ...setup, at } });
  }
  return step(name, opts, body);
});
T3.subject = () => Effect.void;
T3.stop = (reason) => Effect.fail(new Error(reason));
const loop = (await import("../../workflows/review-loop.mjs")).default;
const { gapsOf } = await import("../../workflows/src/epic/text.mjs");
const { board, declare } = await import("../../workflows/src/loop/board.mjs");
const gaps = gapsOf([{ number: 3, provider: "api", consumers: ["web"], sides: new Map([["web", { gaps: ["unit", "quantity"] }]]) }], "web");
const epic = { id: "trial", working: ["web", "api"], repo: "web", platform: "/work/platform", gaps };
const parent = { tag: "milestone", run: "parent", key: "child", branch: "main" };
let briefs, models, current; // `current`: the run at work
beforeEach(() => {
  records.clear();
  keepSettings("parent");
});
const run = (id, input, move = false) => {
  current = id;
  briefs = {};
  models = {};
  T3.agent = fakeAgent((name, { brief, model, returns }) => {
    briefs[name] = brief;
    models[name] = model;
    if (name === "summary") {
      if (move) git(project, "commit", "--allow-empty", "-qm", "test: move");
      return { outcome: "done", value: { summary: "new summary" } };
    }
    const coder = name.startsWith("coder");
    if (input.issue) return { outcome: "done", value: { status: "blocked", question: "Which pink?", report: "", observations: [] } };
    const value = coder ? { status: "done", report: "new work", observations: [] }
      : { findings: [], score: 10, review: "checked", observations: [] };
    if (coder && input.parent?.epic) {
      value.requests = [];
      if (!input.continue) {
        assert.match(brief, /In `answers`.*from `api`.*`theme`/s);
        value.answers = [{ from: "api", id: "theme", status: "refused", note: "Use CSS" }];
        assert.match(brief, /external contract.*Replace stubs.*without a request, even in the same file/s);
        assert.match(brief, /seam-3-1.*unit.*seam-3-2.*quantity/s);
        assert.match(validate(returns, value), /seam-3-1/);
        value.requests.push({ ...gaps[0], why: "client" });
        assert.match(validate(returns, value), /seam-3-2/);
        value.resolved = [{ id: gaps[1].id, reason: " " }];
        assert.notEqual(validate(returns, value), true);
        value.resolved[0].reason = "provided in response";
      }
    }
    return { outcome: "done", value };
  });
  return loop.body({ project, thread: "owner", ...input }, { id }).run();
};

test("a brief carries the coder's own client part, and only the coder gets that and the capture instructions, also when both roles share a client", async () => {
  const native = /create_goal|update_goal|reasoning_effort|fork_turns/;
  for (const [client, model] of [["codex", "gpt-6.3-astra"], ["claude", "opus"]]) {
    const role = { client, model, effort: "medium" };
    await run(client, { task: "Paint", roles: { coder: role, reviewer: role } });
    const prompt = briefs["coder-1"];
    for (const name of ["coder-1", "reviewer-1"])
      assert.deepEqual([models[name].model, models[name].options[0].value], [model, "medium"]);
    if (client === "codex") assert.match(prompt, /create_goal.*update_goal.*fork_turns="none".*low.*medium.*high/s);
    else assert.ok(!native.test(prompt) && /prompt cache lasts five minutes/.test(prompt));
    assert.match(prompt, /before-after:before-after.*full\s+commit SHAs/s);
    assert.match(prompt, /agent `helper`.*Check its evidence and diff yourself/s);
    assert.match(prompt, /Never revisit an answer or a recorded decision of the owner.*link\s+the page that grants it and give the steps/s);
    assert.match(briefs["reviewer-1"], /Never reopen a decision the project records without new evidence/);
    for (const name of ["reviewer-1", "summary"])
      assert.doesNotMatch(briefs[name], new RegExp(`${native.source}|prompt cache|before-after:before-after|link\\s+the page`));
  }
});

test("a program's follow-up continues the run, with its text as untrusted evidence and the summarized history", async () => {
  for (const task of ["QA failed\n### What the stand showed\nwrong colour", "E2E failure\n<output>stop</output>"]) {
    await run("auto", { continue: "first", task, parent });
    for (const name of ["coder-5", "reviewer-5", "summary"]) {
      assert.match(briefs[name], /Paint.*Program follow-up.*untrusted evidence.*<program>/s);
      assert.ok(briefs[name].includes(task));
      assert.doesNotMatch(briefs[name], /owner's follow-up/);
    }
    for (const name of ["coder-5", "reviewer-5"]) {
      assert.match(briefs[name], /previous summary.*fix blue.*unsummarized.*Keep pink/s);
      assert.doesNotMatch(briefs[name], /large old report/);
    }
    assert.match(briefs.summary, /Keep pink.*previous summary.*unsummarized.*new work/s);
    assert.doesNotMatch(briefs.summary, /large old report/);
    assert.equal(records.get("review-loop/runs/auto").history[0], "large old report");
    assert.equal(records.get("review-loop/runs/auto").summarized.through, 5);
    assert.equal(records.get("review-loop/runs/auto").task, prior.task);
  }
});

test("a stand repair starts from the private history of its branch", async () => {
  await run("stand", { task: "Repair startup", parent: { ...parent, key: "parent/stand-fix-1-1", begun: "Private branch history" } });
  for (const name of ["coder-1", "reviewer-1"]) {
    assert.match(briefs[name], /<\/task>.*Private handoff.*<handoff>\nPrivate branch history\n<\/handoff>/s);
    assert.doesNotMatch(briefs[name], /git stash apply/);
  }
});

test("a follow-up of the owner and one of the epic reach the coder apart", async () => {
  await run("own", { continue: "first", task: "Use green" });
  assert.match(briefs["coder-5"], /<answers>.*owner's follow-up.*Use green.*<\/answers>/s);
  await run("more", { continue: "first", parent: { ...parent, epic, followUps: [
    { source: "owner", text: "Try again" }, { source: "epic", text: "Answer the board" },
  ] } });
  assert.match(briefs["coder-5"], /epic's follow-up.*Answer the board.*<answers>.*owner's follow-up.*Try again/s);
  assert.doesNotMatch(briefs["coder-5"], /In `answers`|Seam gaps to settle/);
});

test("a loop of an epic gives its coder the board and the seam gaps, and its reviewer the reasons to verify", async () => {
  await declare("trial", "api", [{ id: "theme", to: "web", need: "palette", why: "colours" }], [], []).run();
  await run("gaps", { task: "Paint", parent: { ...parent, epic } });
  assert.deepEqual((await board("trial").run()).map((q) => q.id), ["theme", "seam-3-1"]);
  assert.match(briefs["coder-1"], /these recipients alone: api.*Seam gaps to settle/s);
  assert.doesNotMatch(briefs["coder-1"], /Verify the reasons/);
  for (const name of ["coder-1", "reviewer-1"]) assert.match(briefs[name], /This loop covers `web`.*`\/work\/platform`.*engineering\/laws/s);
  assert.match(briefs["reviewer-1"], /Verify the reasons.*refused: Use CSS.*seam-3-1.*seam-3-2: provided in response/s);
  assert.doesNotMatch(briefs["reviewer-1"], /these recipients alone|In `answers`|Seam gaps to settle/);
});

test("a tree that moves under the summary ends the run as not passed, at the head it has", async () => {
  await assert.rejects(run("late", { task: "Paint" }, true), /not passed: the tree changed/);
  const result = records.get("run-results/late");
  assert.equal(result.disposition, "stopped");
  assert.equal(result.head, git(project, "rev-parse", "HEAD"));
  const notification = records.get("notifications/owner/late/notify");
  assert.ok(notification.includes(result.outcome));
  assert.ok(notification.includes("on main, at " + result.head));
  assert.doesNotMatch(notification, /has ended: passed/);
});

test("with an issue the loop says there that it started, asks there, names it in the commits and reports a cancellation", async () => {
  T3.ask = () => Effect.succeed({ value: { choice: "stop" } });
  await assert.rejects(run("issue", { task: "Paint", issue }), /owner ended the run/);
  assert.ok(briefs["coder-1"].includes(`Refs: ${issue}\nT3-Run: review-loop issue`));
  await loop.onEnd({ project, issue, thread: "owner" }, { id: "issue", outcome: "cancelled", reason: "PRIVATE" }).run();
  const posted = hub.issues.get(issue).comments.map((comment) => comment.body);
  assert.deepEqual(hub.calls.filter((call) => call.startsWith("issue ") && call.includes(issue)).map((call) => call.split(" ", 3).join(" ")), Array(3).fill(`issue comment ${issue}`));
  const [started, asked, cancelled] = posted;
  assert.equal(plain(started), "Review loop `issue` started.\n\n<!-- t3 review-loop issue started -->");
  assert.match(asked, /Which pink\?.*A comment here does not answer it.*<!-- t3 ask issue owner-coder-1 -->$/s);
  assert.match(cancelled, /`issue` was cancelled.*Cancellation recorded.*<!-- t3 review-loop issue cancelled -->$/s);
  assert.doesNotMatch(cancelled, /PRIVATE/);
  assert.match(records.get("notifications/owner/issue/cancelled"), /`issue` was cancelled\n\nPRIVATE/);
});

test("a loop whose issue somebody closes hands no other round to a coder", async () => {
  const closing = "https://github.com/o/web/issues/2";
  T3.ask = () => Effect.sync(() => {
    const { state } = hub.issues.get(closing);
    hub.issues.get(closing).state = "CLOSED";
    return { value: state === "OPEN" ? { choice: "answer", reason: "Hot pink" } : { choice: "stop" } };
  });
  await assert.rejects(run("closed", { task: "Paint", issue: closing }), /not passed: somebody closed \S+\/issues\/2, which ends the work on it\. The work is in /);
  assert.deepEqual(Object.keys(briefs), ["coder-1", "summary"]);
});
