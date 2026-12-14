// The accepted commit is on origin before the final report. Move the local
// branch at that boundary, then finish by budget or by the owner's stop.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { threadShow, fakeStart, fakeAge, git, projectCommand, records, replay } from "./test-runtime.mjs";

const tmp = process.env.HOME = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "program-end-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
const root = join(tmp, "o", "shop");
const origin = root + ".git";
const url = "https://github.com/o/shop";
const issue = url + "/issues/1";
const branch = "program/abcd1234";
const { execFile } = childProcess;
let accepted, worktree, pullLists, edits, pushes, runs, scanned;
const reports = [];
const github = [];
let lost;
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (threadShow(file, args)) return execFile(file, args, options, done);
  if (projectCommand(file, args)) {
    if (args[0] === "push") pushes++;
    return execFile(file, args, options, done);
  }
  if (file === "age" || file === "ssh-keygen") return fakeAge(file, args, done);
  const send = (data) => done(null, typeof data === "string" ? data : JSON.stringify(data), "");
  if (file === "node") return send("Usage");
  if (file === "t3") {
    assert.deepEqual(args, ["workflow", "show", "abcd1234", "--json"]);
    return send({ steps: [] });
  }
  if (file === "mise") return send({});
  if (file === "tail") return execFile(file, args, options, done);
  assert.equal(file, "gh");
  github.push(...args);
  switch (args.slice(0, 2).join(" ")) {
    case "api graphql":
      if (args[3].includes("pullRequests(")) {
        pullLists++;
        const nodes = [{ url: url + "/pull/3", headRefOid: accepted, headRefName: branch, baseRefName: "main",
          state: "OPEN", isDraft: true, headRepository: { id: "shop" } }];
        return send([{ data: { repository: { id: "shop", url, defaultBranchRef: { name: "main" }, pullRequests: { nodes } } } }]);
      }
      return send({ data: { resource: {
        title: "Export", body: "", viewerDidAuthor: false, url: issue,
        repository: { planningStatuses: { nodes: [{ id: "1", name: "In progress" }] } },
        comments: { nodes: [], pageInfo: { hasNextPage: false } }, subIssues: { nodes: args[3].includes("comments(last:") ? [{
          url: url + "/issues/2", state: "CLOSED", stateReason: "COMPLETED", viewerDidAuthor: true,
          body: "<!-- t3 program abcd1234 m1 -->", comments: { nodes: [{ body: reports.at(-1), viewerDidAuthor: true }] },
        }] : [] },
      } } });
    case "issue list": return send([]);
    case "issue view": return send({ parent: { url: issue }, subIssues: { nodes: [] } });
    case "issue create": return send(url + "/issues/2");
    case "issue close":
      assert.equal(git(origin, "rev-parse", branch), accepted);
      git(worktree, "commit", "--allow-empty", "-qm", "unreviewed");
      return send("");
    case "issue comment": reports.push(args.at(-1)); return send(issue);
    case "issue edit": return send("");
    case "pr edit": edits++; return send("");
    default: throw Error(args.join(" "));
  }
});
syncBuiltinESMExports();
Object.assign(T3, {
  stop: (reason) => Effect.fail(new Error(reason)),
  runs: () => Effect.succeed(runs),
  start: fakeStart(async ({ name }, input, { key }) => {
    if (name === "program") {
      assert.equal(key, "abcd1234/m2/abcd1234");
      runs.push({ id: "next", workflow: name, status: "running", key, endedAt: null });
      if (lost) throw new Error("lost reply");
      return { runId: "next" };
    }
    assert.equal(name, "review-loop");
    worktree = input.worktree;
    git(worktree, "commit", "--allow-empty", "-qm", "reviewed");
    accepted = git(worktree, "rev-parse", "HEAD");
    const base = git(worktree, "rev-parse", "HEAD~");
    records.set("run-results/build", { disposition: "passed", outcome: "reviewed", worktree, score: 10, head: accepted,
      branch: git(worktree, "branch", "--show-current"), summary: "",
      ...(scanned && { comparison: await inspectPair(tmp,
        { base, head: accepted, format: "txt", description: "Export adds headers" }, base, accepted).run() }) });
    runs.push({ id: "build", title: "Built", workflow: name, status: "completed", key, endedAt: "now" });
    return { runId: "build" };
  }),
});
const { default: program } = await import("../program.mjs");
const { successorKey } = await import("./program-stop.mjs");
const { inspectPair } = await import("./comparison.mjs");
// Global hooks for the run that reads this config: its pre-commit refuses a file as a secret scanner would.
const hooks = mkdtempSync(join(tmp, "hooks-"));
writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\n! git grep --cached PRIVATE-token\n", { mode: 0o755 });
writeFileSync(join(tmp, "gitconfig"), `[core]\n\thooksPath = ${hooks}\n[user]\n\tname = t\n\temail = t@example.org\n`);
for (const side of ["before", "after"]) writeFileSync(join(tmp, side + ".txt"), side + " PRIVATE-token");
const input = { root, issue, goal: "Export", epic: { planReviewers: [] } };
const run = { id: "abcd1234" };
const setup = (command) => {
  records.clear();
  runs = [];
  reports.length = pullLists = edits = pushes = 0;
  git(tmp, "init", "--bare", "-qb", "main", origin);
  git(tmp, "clone", "-q", origin, root);
  git(root, "config", "user.name", "t");
  git(root, "config", "user.email", "t@example.org");
  writeFileSync(join(root, "t3.json"), JSON.stringify({ scripts: [{ name: "ci", command }] }));
  git(root, "add", ".");
  git(root, "commit", "-qm", "start");
  return replay();
};
for (const ending of ["limit", "stop", "handoff", "lost"]) {
  const history = setup("true");
  T3.agent = history.agent(() => ({ outcome: "done", value: {
    done: false, title: "Export", task: "Export", note: "",
  } }));
  if (ending === "stop" || ending === "handoff")
    records.set("program-stops/abcd1234", { url: ending === "stop" ? issue : null, hard: false, command: 7 });
  lost = ending === "lost";
  scanned = ending === "limit";
  if (scanned) process.env.GIT_CONFIG_GLOBAL = join(tmp, "gitconfig");
  const body = program.body({ ...input, milestones: ending === "limit" ? 1 : 2 }, run);
  if (ending === "handoff") assert.equal((await history.run(body)).next, "next");
  else await assert.rejects(history.run(body), { limit: /limit of milestones/, stop: /owner stopped/, lost: /lost reply/ }[ending]);
  assert.ok(reports.at(-1).includes(url + "/pull/3"));
  if (ending === "limit" || ending === "stop") {
    assert.match(reports.at(-1), ending === "limit" ? /limit of milestones/ : /owner stopped/);
    assert.match(reports.at(-1), /\/t3 resume/);
    assert.ok(!reports.at(-1).includes(tmp));
  }
  if (scanned) {
    // The hook refused the comparison's commit. The merge stands and the report names the step. A replay without
    // the hook leaves the commit alone: nothing more is pushed.
    assert.match(history.journal.get("comparison-commit-root").reason, /PRIVATE-token/);
    assert.match(reports.at(-2), /Comparison left out.*Comparison not committed.*\[comparison-commit-root\].*run=abcd1234/s);
    assert.ok(!github.join("\n").includes("PRIVATE-token"));
    rmSync(join(hooks, "pre-commit"));
    await assert.rejects(history.run(body), /limit of milestones/);
    delete process.env.GIT_CONFIG_GLOBAL;
  }
  if (ending === "handoff" || lost) {
    const other = { workflow: "program", status: "running", endedAt: null };
    runs.push({ ...other, id: "restart", key: successorKey(run.id, 2, "other") },
      { ...other, id: run.id, key: successorKey(run.id, 1, run.id) });
    const cancelled = [];
    T3.cancel = (id) => Effect.sync(() => {
      assert.equal(records.get("program-stops/abcd1234").hard, true);
      cancelled.push(id);
      runs.find((r) => r.id === id).endedAt = "now";
    });
    const cancel = () => program.onEnd(input, { ...run, outcome: "cancelled", reason: "PRIVATE-cancel" }).run();
    await cancel();
    await cancel();
    assert.deepEqual(cancelled, ["next"]);
    assert.ok(!github.join("\n").includes("PRIVATE-cancel"));
    assert.ok(!records.has("program-stops/other"));
    await assert.rejects(replay().run(program.body({ ...input, chain: run.id, program: run.id, milestone: 2 }, { id: "late" })), /stopped the program/);
  }
  assert.notEqual(git(root, "rev-parse", branch), accepted);
  assert.equal(git(origin, "rev-parse", branch), accepted);
  assert.deepEqual([pushes, pullLists, edits], [1, 1, 1]);
  for (const path of [root, origin, worktree]) rmSync(path, { recursive: true });
}

// The last failed gate must stay actionable without leaking the log to any GitHub call.
github.length = 0;
const history = setup("echo PRIVATE-diagnostic; exit 42");
const briefs = [];
T3.agent = history.agent((_, { brief }) => {
  briefs.push(brief);
  return { outcome: "done", value: {
    done: true, note: "Export", coverage: [{ criterion: "gate", repo: "root", file: "t3.json", line: 1 }],
  } };
});
await assert.rejects(history.run(program.body(input, run)), /PRIVATE-diagnostic/);
assert.match(briefs[1], /PRIVATE-diagnostic/);
assert.match(history.journal.get("goal-ci-3").reason, /PRIVATE-diagnostic/);
assert.match(reports.at(-1), /Final CI failed.*goal-ci-3.*run=abcd1234/);
assert.ok(!github.some((arg) => arg.includes(tmp) || arg.includes("PRIVATE-diagnostic")));

// A failed setup leaves no branch to report. The issue names the step and keeps its output private.
for (const path of [root, origin, worktree]) rmSync(path, { recursive: true });
github.length = 0;
const unplaced = setup("true");
writeFileSync(join(root, "t3.json"), JSON.stringify({ scripts: [
  { name: "ci", command: "true" }, { name: "setup", command: "echo PRIVATE-setup; exit 1", runOnWorktreeCreate: true },
] }));
git(root, "commit", "-qam", "setup");
await assert.rejects(unplaced.run(program.body(input, run)), /PRIVATE-setup/);
assert.match(reports.at(-1), /ended at milestone 1.*Setup failed.*\[setup\].*run=abcd1234/s);
assert.ok(!github.some((arg) => arg.includes(tmp) || arg.includes("PRIVATE-setup")));
