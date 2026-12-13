// Use the actual prompt loader, result codecs, board and git with scripted agents and handoffs.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fakeStep, git, projectCommand, records, validate } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "loop-follow-"));
process.env.HOME = process.env.TMPDIR = tmp;
const project = join(tmp, "o/web");
const { execFile } = childProcess;
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (projectCommand(file, args) || file === "tail") return execFile(file, args, options, done);
  if (file === "mise") return done(null, "{}", "");
  assert.fail(`unexpected ${file} ${args.join(" ")}`);
});
syncBuiltinESMExports();
try {
  mkdirSync(project, { recursive: true });
  git(project, "init", "-qb", "main");
  writeFileSync(join(project, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
  git(project, "add", ".");
  git(project, "commit", "-qm", "test: gate");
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
  const loop = (await import("../review-loop.mjs")).default;
  const { gapsOf } = await import("./epic-text.mjs");
  const { board } = await import("./requests.mjs");
  const gaps = gapsOf([{ number: 3, provider: "api", consumers: ["web"], sides: new Map([["web", { gaps: ["unit", "quantity"] }]]) }], "web");
  const epic = {
    id: "trial", working: ["web", "api"], repo: "web", rules: "shared", rulesRoot: project,
    rootHead: base, rulesStamp: "policy", gaps,
  };
  const briefs = {};
  const run = (id, input, move = false) => {
    T3.agent = { try: (name, { brief, returns }) => Effect.sync(() => {
      briefs[name] = brief;
      if (name === "summary") {
        if (move) git(project, "commit", "--allow-empty", "-qm", "test: move");
        return { outcome: "done", value: "new summary" };
      }
      const coder = name.startsWith("coder");
      const value = coder ? { status: "done", report: "new work", observations: [] }
        : { findings: [], score: 10, review: "checked", observations: [] };
      if (coder && input.epic) {
        value.requests = [];
        if (!input.continue) {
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
      assert.equal(validate(returns, value), true);
      return { outcome: "done", value };
    }) };
    return loop.body({ project, thread: "owner", ...input }, { id }).run();
  };
  const waited = { tag: "milestone", run: "parent", key: "child" };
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
  await run("own", { continue: "first", task: "Use green" });
  assert.match(briefs["coder-5"], /<answers>.*owner's follow-up.*Use green.*<\/answers>/s);
  await run("more", { continue: "first", waited, epic, followUps: [
    { source: "owner", text: "Try again" }, { source: "epic", text: "Answer the board" },
  ] });
  assert.match(briefs["coder-5"], /epic's follow-up.*Answer the board.*<answers>.*owner's follow-up.*Try again/s);
  await run("gaps", { task: "Paint", epic, waited });
  assert.equal((await board("trial").run())[0].id, "seam-3-1");
  assert.match(briefs["reviewer-1"], /seam-3-2: provided in response/);
  assert.equal(records.get("run-results/gaps").rootHead, base);
  await assert.rejects(run("late", { task: "Paint" }, true), /not passed: the tree changed/);
  const result = records.get("run-results/late");
  assert.equal(result.disposition, "stopped");
  assert.equal(result.head, git(project, "rev-parse", "HEAD"));
  const notification = records.get("notifications/owner/late/notify");
  assert.ok(notification.includes(result.outcome));
  assert.ok(notification.includes("on main, at " + result.head));
  assert.doesNotMatch(notification, /has ended: passed/);
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(tmp, { recursive: true, force: true });
}
