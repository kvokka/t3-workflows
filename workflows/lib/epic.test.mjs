// Worktree input that stops an epic, through its body with real git and local stand-ins for GitHub and T3.
import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fakeAge, records } from "./test-runtime.mjs";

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
  if (file === "gh" && args[0] === "pr") return done(null, args[1] === "list" ? "[]" : "pull", "");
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
  agent: { try: (name) => Effect.succeed(name === "plan-1" ? { outcome: "done", value: plan } : { outcome: "failed", reason: "no session" }) },
});

try {
  const { default: epic } = await import("../epic.mjs");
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
    for (const [, message] of told.splice(0)) assert.ok(message.includes(reason));
  };

  await stopped("missing", { base: "feature" }, `the base "feature" names no commit in ${root}`, []);
  execFileSync("git", ["branch", "feature"], { cwd: root });
  await stopped("partial", { base: "feature" }, `the base "feature" names no commit in ${api}`, ["root"]);
  await stopped("planned", { worktrees: { root, api: tmp } }, `${tmp} is no worktree of ${api}`, ["root"]);

  // Git can resolve the base, but cannot write the branch. The failed step stays retryable.
  writeFileSync(join(root, ".git", "refs", "heads", "epic", "locked.lock"), "");
  await assert.rejects(run("locked", { base: "main" }), /cannot lock ref/);
  assert.equal(records.has("run-results/locked"), false);
  await assert.rejects(run("nogit", { root: tmp, base: "main" }), /git rev-parse in .*not a git repository/);
  assert.equal(records.get("run-results/nogit").disposition, "stopped");
  assert.deepEqual(told.splice(0).map(([to]) => to), [issue, thread]);

  // The branch moved after a loop passed. Both the PR and the program get the commit the loop reviewed.
  const { finishOf } = await import("./epic-finish.mjs");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  const remote = join(tmp, "o", "remote");
  git("init", "-q", "--bare", remote);
  git("remote", "add", "origin", remote);
  const branch = "epic/test";
  git("switch", "-qc", branch);
  const base = git("rev-parse", "HEAD");
  const commit = (message) => git("-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "--allow-empty", "-qm", message);
  commit("reviewed");
  const head = git("rev-parse", "HEAD");
  commit("later");
  await finishOf({
    input: { root, worktrees: { root } }, run: { id: "test" }, id: "test", branch, issue, task: "build", headline: "build",
    prompts: { summary: "" }, log: [], places: { root: { path: root, base } }, tickets: {},
    last: { root: { result: { disposition: "passed", head } } }, plan: { ...plan, repos: [{ repo: "root", task: "build", done: "built" }] },
  }, "passed", "reviewed").run();
  const [published] = records.get("run-results/test").repos;
  assert.equal(published.pull, "pull");
  assert.equal(published.head, head);
  assert.equal(git("--git-dir", remote, "rev-parse", branch), head);
  assert.notEqual(git("rev-parse", branch), head);
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(tmp, { recursive: true, force: true });
}
