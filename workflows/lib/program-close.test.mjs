// Lose the worker after publishing the accepted commit. A replacement must settle the issue before delivery.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fakeAge, fakeStart, fakeStep, git, projectCommand, records, replay, threadShow } from "./test-runtime.mjs";

const tmp = process.env.HOME = mkdtempSync(join(tmpdir(), "program-close-"));
const root = join(tmp, "o", "shop");
const origin = root + ".git";
const target = { id: "shop", url: "https://github.com/o/shop", defaultBranchRef: { name: "main" } };
const issue = target.url + "/issues/1", ticket = target.url + "/issues/2";
const branch = "program/aaaa";
const milestone = { viewerDidAuthor: true, url: ticket, state: "OPEN" };
const comments = { [issue]: [], [ticket]: [] };
const pulls = [], builds = [];
let closes = 0, head;
const { execFile } = childProcess;
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (projectCommand(file, args) || file === "tail" || threadShow(file, args)) return execFile(file, args, options, done);
  if (["age", "ssh-keygen"].includes(file)) return fakeAge(file, args, done);
  const send = (result) => done(null, typeof result === "string" ? result : JSON.stringify(result), "");
  if (file === "mise") return send({});
  if (file === "t3") {
    assert.deepEqual(args, ["workflow", "show", "aaaa", "--json"]);
    return send({ run: { status: "cancelled", endedAt: "now" }, steps: [{ name: "onEnd", status: "completed" }] });
  }
  assert.equal(file, "gh");
  const [what, op, url] = args;
  if (what === "issue") {
    if (op === "list") return send([]);
    if (op === "view") return send({ subIssues: { nodes: [] }, parent: { url: issue } });
    if (op === "edit") return send("");
    if (op === "comment") {
      comments[url].push({ body: args.at(-1), url: url + "#comment", viewerDidAuthor: true });
      return send(url + "#comment");
    }
    if (op === "create") {
      Object.assign(milestone, { title: args[3], body: args[5] });
      return send(ticket);
    }
    assert.deepEqual([op, url, args.at(-1)], ["close", ticket, "completed"]);
    closes++;
    Object.assign(milestone, { state: "CLOSED", stateReason: "COMPLETED" });
    return done({ code: 1 }, "", "lost close response");
  }
  if (what === "pr") {
    if (op === "create") {
      pulls.push({ url: target.url + "/pull/3", isDraft: true, state: "OPEN", headRefName: branch,
        headRefOid: head, headRepository: target, baseRefName: "main", body: args.at(-1), title: "Export" });
      return send(pulls[0].url);
    }
    if (op === "edit") pulls[0].body = args.at(-1);
    else {
      assert.equal(op, "ready");
      pulls[0].isDraft = false;
    }
    return send("");
  }
  assert.equal(op, "graphql");
  const query = args[3];
  if (query.includes("pullRequests(")) return send([{ data: { repository: { ...target, pullRequests: { nodes: pulls } } } }]);
  if (query.includes("on PullRequest")) return send({ data: { repository: target, resource: pulls[0] } });
  if (query.includes("planningStatuses")) return send({ data: { resource: { repository: { planningStatuses: { nodes: [] } } } } });
  const current = args.at(-1).slice(4);
  const nodes = current === ticket ? [] : [{ ...milestone, comments: { nodes: comments[ticket].slice(-1) } }];
  const resource = { url: current, viewerDidAuthor: false, title: "Export", body: "", subIssues: { nodes },
    comments: { nodes: comments[current], pageInfo: { hasNextPage: false } } };
  send({ data: { resource } });
});
syncBuiltinESMExports();

try {
  git(tmp, "init", "--bare", "-qb", "main", origin);
  git(tmp, "clone", "-q", origin, root);
  writeFileSync(join(root, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  git(root, "push", "-q", "origin", "main");
  T3.stop = (reason) => Effect.fail(new Error(reason));
  T3.runs = ({ workflow }) => Effect.succeed(workflow === "review-loop" ? builds : []);
  T3.start = fakeStart(({ name }, { worktree, branch }, { key }) => {
    assert.equal(name, "review-loop");
    writeFileSync(join(worktree, "export.test"), "Export orders");
    git(worktree, "add", ".");
    git(worktree, "commit", "-qm", "export");
    head = git(worktree, "rev-parse", "HEAD");
    records.set("run-results/build", { disposition: "passed", outcome: "passed", branch, worktree, score: 10, head, summary: "" });
    builds.push({ workflow: name, key, id: "build", title: "Export", status: "completed", endedAt: "now" });
    return { runId: "build" };
  });
  const { default: program } = await import("../program.mjs");
  const input = { root, issue, goal: "Export orders", epic: { planReviewers: [] } };
  const first = replay();
  T3.agent = first.agent(() => ({ outcome: "done", value: { done: false, title: "Export", task: input.goal, note: "" } }));
  const step = T3.step;
  T3.step = fakeStep((name, options, body) => name === "gh-close" ? Effect.fail(new Error("interrupted")) : step(name, options, body));
  await assert.rejects(first.run(program.body(input, { id: "aaaa" })), /interrupted/);
  assert.ok(first.journal.has("publish-1"));
  assert.equal(git(origin, "rev-parse", branch), head);
  assert.equal(milestone.state, "OPEN");
  assert.equal(comments[ticket].length, 0);
  await program.onEnd(input, { id: "aaaa", outcome: "cancelled" }).run();

  const resume = (id, next = replay()) => {
    T3.agent = next.agent((name) => ({ outcome: "done", value: name.startsWith("completion-") ? { gaps: [] }
      : { done: true, note: "Export complete", coverage: [{ criterion: "Export", repo: "root", file: "export.test", line: 1 }] } }));
    return next.run(program.body({ ...input, program: "aaaa" }, { id }));
  };
  git(origin, "update-ref", "refs/heads/" + branch, "main");
  await assert.rejects(resume("lost"), /must be reachable/);
  assert.deepEqual([milestone.state, closes, pulls.length], ["OPEN", 0, 0]);
  git(root, "push", "-q", "origin", branch);
  Object.assign(milestone, { state: "CLOSED", stateReason: "NOT_PLANNED" });
  await assert.rejects(resume("manual"), /Published milestone 1 needs its original closing record/);
  Object.assign(milestone, { state: "OPEN", stateReason: null });
  await assert.rejects(resume("closing"), /lost close response/);
  assert.equal(milestone.state, "CLOSED");
  assert.ok(records.has(branch + "/closing"));

  // A retry must check the closing proof again after a pause between editing the draft and marking it ready.
  const next = replay();
  const retry = () => resume("resume", next);
  const original = T3.step;
  T3.step = fakeStep((name, options, body) => name === "gh-ready-end-1" ? Effect.fail(new Error("paused")) : original(name, options, body));
  await assert.rejects(retry(), /paused/);
  T3.step = original;
  assert.ok(!records.has(branch + "/closing"));
  assert.ok(pulls[0].isDraft);
  Object.assign(milestone, { state: "OPEN", stateReason: null });
  await assert.rejects(retry(), /Incomplete milestone history/);
  Object.assign(milestone, { state: "CLOSED", stateReason: "COMPLETED" });
  const { closureMark, milestoneLinks } = await import("./program-told.mjs");
  const other = closureMark("aaaa", "m1", "merge", false, [{ repo: "root", head: git(root, "rev-parse", "main") }], null);
  comments[ticket].push({ viewerDidAuthor: true, body: other });
  await assert.rejects(retry(), /Milestone history changed/);
  assert.ok(pulls[0].isDraft);
  comments[ticket].pop();
  const result = await retry();
  assert.deepEqual([result.milestones, milestone.state, closes, pulls[0].isDraft], [1, "CLOSED", 1, false]);
  assert.ok(pulls[0].body.includes("Closes " + ticket));
  assert.ok(comments[ticket][0].body.includes(head));
  assert.equal(builds.length, 1);

  // With no pending publication, a reopened milestone requires replanning. Draft previews still work.
  Object.assign(milestone, { state: "OPEN", stateReason: null });
  pulls[0].isDraft = true;
  await assert.rejects(milestoneLinks(root, issue, "aaaa", 0, true).run(), /Incomplete milestone history/);
  await program.onEnd(input, { id: "resume", outcome: "completed" }).run();
  await assert.rejects(resume("replan"), /Milestone 1 is still open/);
  assert.equal(closes, 1);
  assert.ok(pulls[0].isDraft && pulls[0].body.includes(ticket) && !pulls[0].body.includes("Closes"));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
