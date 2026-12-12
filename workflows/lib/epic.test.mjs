// Worktree input that stops an epic, through its body with real git and local stand-ins for GitHub and T3.
import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { records } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "epic-input-"));
const root = join(tmp, "root");
const api = join(tmp, "api");
const issue = "https://example.org/root/issues/1";
const thread = "thread";
const told = [];
const execFile = childProcess.execFile;
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (file === "git") return execFile(file, args, options, done);
  if (file === "gh" && args[0] === "api") return done(null, JSON.stringify({ data: { resource: { comments: { nodes: [] } } } }), "");
  if (file === "gh" && args[1] === "view")
    return done(null, JSON.stringify(args.at(-1) === "comments" ? { comments: [] } : { url: issue, title: "build", body: "" }), "");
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
    mkdirSync(cwd);
    const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
    git("init", "-qb", "main");
    git("config", "core.hooksPath", "/dev/null");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-qm", "project");
  }
  writeFileSync(join(root, "epic.json"), JSON.stringify({ repos: { api: { path: "../api" } } }));
  const run = (id, input) => epic.body({ root, issue, thread, planReviewers: [], worktrees: { root, api }, ...input }, { id }).run();
  const stopped = async (id, input, reason, prepared) => {
    await assert.rejects(run(id, input), { message: reason });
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
  writeFileSync(join(tmp, "epic.json"), JSON.stringify({ repos: { api: { path: "api" } } }));
  await assert.rejects(run("nogit", { root: tmp, base: "main" }), /git rev-parse in .*not a git repository/);
  assert.equal(records.has("run-results/nogit"), false);
  assert.deepEqual(told, []);
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(tmp, { recursive: true, force: true });
}
