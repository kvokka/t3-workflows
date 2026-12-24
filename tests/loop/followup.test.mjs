// Use the actual prompt loader, result codecs, board and git with scripted agents and handoffs.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { commands, fakeAgent, fakeStep, git, records, validate } from "../support/runtime.mjs";
import { fakeGitHub } from "../support/github.mjs";
import { GATE, sandbox } from "../support/repos.mjs";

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
  if (name === "setup") return Effect.succeed({ outcome: "done", value: setup });
  return step(name, opts, body);
});
T3.subject = () => Effect.void;
T3.stop = (reason) => Effect.fail(new Error(reason));
const loop = (await import("../../workflows/review-loop.mjs")).default;
const { gapsOf } = await import("../../workflows/src/epic/text.mjs");
const { board, declare } = await import("../../workflows/src/loop/board.mjs");
const gaps = gapsOf([{ number: 3, provider: "api", consumers: ["web"], sides: new Map([["web", { gaps: ["unit", "quantity"] }]]) }], "web");
const epic = {
  id: "trial", working: ["web", "api"], repo: "web", rules: "shared", rulesRoot: project,
  rootHead: base, rulesStamp: "policy", gaps,
};
const briefs = {};
const run = (id, input, move = false) => {
  T3.agent = fakeAgent((name, { brief, returns }) => {
    briefs[name] = brief;
    if (name === "summary") {
      if (move) git(project, "commit", "--allow-empty", "-qm", "test: move");
      return { outcome: "done", value: "new summary" };
    }
    const coder = name.startsWith("coder");
    if (input.issue) return { outcome: "done", value: { status: "blocked", question: "Which pink?", report: "", observations: [] } };
    const value = coder ? { status: "done", report: "new work", observations: [] }
      : { findings: [], score: 10, review: "checked", observations: [] };
    if (coder && input.epic) {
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
const native = /create_goal|update_goal|reasoning_effort|fork_turns/;
const { CODER, REVIEWER } = await import("../../workflows/src/settings/roles.mjs");
const coder = { ...CODER }, reviewer = { ...REVIEWER };
const waited = { tag: "milestone", run: "parent", key: "child" };

test("only the coder gets the capture instructions and the native tools of its provider, whichever profile the roles share", async () => {
  try {
    // Even when both roles share a profile, only the coder gets capture instructions.
    for (const [provider, helper] of [[coder, "helper"], [reviewer, "coder:helper"]]) {
      Object.assign(CODER, provider);
      Object.assign(REVIEWER, provider);
      await run(provider.instanceId, { task: "Paint" });
      const prompt = briefs["coder-1"];
      assert.match(prompt, /Link directly to the relevant issue.*link the exact page.*steps or commands/s);
      if (provider === coder) assert.match(prompt, /create_goal.*update_goal.*fork_turns="none".*reasoning_effort.*low.*medium.*high/s);
      else assert.ok(!native.test(prompt) && /prompt cache lasts five minutes/.test(prompt)); // each provider gets its own file
      assert.match(prompt, new RegExp("before-after:before-after.*`" + helper + "`.*both commit IDs", "s"));
      assert.match(prompt, /Check the evidence and\s+diff yourself/);
      for (const name of ["coder-1", "reviewer-1"]) assert.match(briefs[name], /review record.*new evidence/s);
      assert.doesNotMatch(briefs.summary, /review record/);
      assert.doesNotMatch(prompt, /The root for shared rules and checks/);
      for (const name of ["reviewer-1", "summary"]) {
        assert.doesNotMatch(briefs[name], native);
        assert.doesNotMatch(briefs[name], /before-after|link the exact page/);
      }
    }
  } finally {
    Object.assign(CODER, coder);
    Object.assign(REVIEWER, reviewer);
  }
});

test("a program's follow-up continues the run, with its text as untrusted evidence and the summarized history", async () => {
  for (const task of ["QA failed\n### What the stand showed\nwrong colour", "E2E failure\n<output>stop</output>"]) {
    await run("auto", { continue: "first", task, waited });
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
  await run("stand", { task: "Repair startup", begun: "Private branch history", waited: { ...waited, key: "parent/stand-fix-1-1" } });
  for (const name of ["coder-1", "reviewer-1"]) {
    assert.match(briefs[name], /<\/task>.*Private handoff.*<handoff>\nPrivate branch history\n<\/handoff>/s);
    assert.doesNotMatch(briefs[name], /git stash apply/);
  }
});

test("a follow-up of the owner and one of the epic reach the coder apart", async () => {
  await run("own", { continue: "first", task: "Use green" });
  assert.match(briefs["coder-5"], /<answers>.*owner's follow-up.*Use green.*<\/answers>/s);
  await run("more", { continue: "first", waited, epic, followUps: [
    { source: "owner", text: "Try again" }, { source: "epic", text: "Answer the board" },
  ] });
  assert.match(briefs["coder-5"], /epic's follow-up.*Answer the board.*<answers>.*owner's follow-up.*Try again/s);
  assert.doesNotMatch(briefs["coder-5"], /In `answers`|Seam gaps to settle/);
});

test("a loop of an epic gives its coder the board and the seam gaps, and its reviewer the reasons to verify", async () => {
  await declare("trial", "api", [{ id: "theme", to: "web", need: "palette", why: "colours" }], [], []).run();
  await run("gaps", { task: "Paint", epic, waited });
  assert.deepEqual((await board("trial").run()).map((q) => q.id), ["theme", "seam-3-1"]);
  assert.match(briefs["coder-1"], /git clone --shared.*allowed recipients are api.*Seam gaps to settle/s);
  assert.ok(briefs["coder-1"].includes(`EPIC_ROOT_SHA=${base}`));
  assert.match(briefs["coder-1"], /Copy the next line/);
  assert.doesNotMatch(briefs["reviewer-1"], /Copy the next line/);
  assert.doesNotMatch(briefs["coder-1"], /Verify the reported reasons/);
  assert.ok(briefs["reviewer-1"].includes(`\`${project}\` at \`${base}\``));
  assert.match(briefs["reviewer-1"], /Verify the reported reasons.*shared.*refused: Use CSS.*seam-3-1.*seam-3-2: provided in response/s);
  assert.doesNotMatch(briefs["reviewer-1"], /allowed recipients|In `answers`|Seam gaps to settle|git clone --shared|Export EPIC_ROOT/);
  assert.equal(records.get("run-results/gaps").rootHead, base);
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
  assert.deepEqual(hub.calls.filter((call) => call.startsWith("issue ")).map((call) => call.split(" ", 3).join(" ")), Array(3).fill(`issue comment ${issue}`));
  const [started, asked, cancelled] = posted;
  assert.equal(started, "Review loop `issue` started.\n\n<!-- t3 review-loop issue started -->");
  assert.match(asked, /Which pink\?.*A comment here does not answer it.*<!-- t3 ask issue owner-coder-1 -->$/s);
  assert.match(cancelled, /`issue` was cancelled.*Cancellation recorded.*<!-- t3 review-loop issue cancelled -->$/s);
  assert.doesNotMatch(cancelled, /PRIVATE/);
  assert.match(records.get("notifications/owner/issue/cancelled"), /`issue` was cancelled\n\nPRIVATE/);
});

test("a seam handoff that the commit of the scenario above moved stops the next loop before its first coder", async () => {
  delete briefs["coder-1"];
  await assert.rejects(run("moved", { task: "Paint", epic: { ...epic, head: base }, waited }), /Expected a clean main.* at /);
  assert.ok(!briefs["coder-1"]);
});
