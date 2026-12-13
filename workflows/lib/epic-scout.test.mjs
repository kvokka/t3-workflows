// Selection and expansion through the epic body, with temporary repositories and T3 stand-ins.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { git, records } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(os.tmpdir(), "scout-"));
const owner = join(tmp, "o");
const root = join(owner, "root");
const a = join(owner, "a");
const b = join(owner, "b");
const ci = '{"scripts":[{"name":"ci","command":"true"}]}';
const commit = (cwd) => {
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", "change");
  return git(cwd, "rev-parse", "HEAD");
};
const calls = [];
const plan = { title: "build", root: "", criteria: ["1. Built"], seams: [], repos: [{ repo: "b", task: "build", done: "built", rules: [] }] };
const runs = [];
let loop;
Object.assign(T3, {
  runs: ({ keyPrefix }) => Effect.sync(() => runs.filter((r) => r.key.startsWith(keyPrefix))),
  start: ({ name }, input, { key }) => Effect.sync(() => {
    assert.equal(name, "review-loop");
    loop = input;
    runs.push({ id: "build", workflow: name, key, title: "Build", status: "completed", endedAt: "now" });
    const { worktree, epic } = input;
    records.set("run-results/build", {
      disposition: "passed", outcome: "built", score: 10, summary: "",
      worktree, branch: git(worktree, "branch", "--show-current"), head: git(worktree, "rev-parse", "HEAD"), rootHead: epic.rootHead,
    });
    return { runId: "build" };
  }),
  ask: (name, options) => {
    calls.push([name, options]);
    return Effect.succeed({ value: options.kind === "plan" ? { choice: "approve" } : { choice: "answer", reason: "Use b" } });
  },
  stop: (reason) => Effect.fail(new Error(reason)),
  agent: { try: (name, options) => {
    calls.push([name, options]);
    if (name === "plan-4" || name === "plan-5") {
      // Move the main checkout both before and after the scout added by the draft.
      writeFileSync(join(b, "t3.json"), "{}");
      writeFileSync(join(b, "extra"), name);
      commit(b);
    }
    const value = name === "select-1" ? { repos: ["unknown"] }
      : name === "select-2" ? { repos: ["a"] }
      : name.startsWith("scout-") ? { involved: true, digest: name }
      : name === "plan-1" ? { ...plan, repos: [], question: "Who owns the missing guide?" }
      : name === "plan-2" ? { ...plan, question: "Should b publish it?" }
      : name === "plan-3" ? { ...plan, repos: [], question: " " }
      : name.startsWith("plan-") ? plan : null;
    return Effect.succeed(value ? { outcome: "done", value, thread: "architect" } : { outcome: "failed", reason: "no session" });
  } },
});
try {
  mock.method(os, "homedir", () => tmp);
  syncBuiltinESMExports();
  const { default: epic } = await import("../epic.mjs");
  const repos = { root: { path: "." } };
  for (const name of ["a", "b", "c", "d", "e", "f"]) repos[name] = { path: `../${name}`, about: name };
  for (const name of Object.keys(repos)) {
    const cwd = join(owner, name);
    mkdirSync(cwd, { recursive: true });
    git(cwd, "init", "-qb", "main");
    git(cwd, "config", "core.hooksPath", "/dev/null");
    writeFileSync(join(cwd, "t3.json"), name === "b" ? "{}" : ci);
    if (name === "root") writeFileSync(join(root, "epic.json"), JSON.stringify({ repos }));
    commit(cwd);
  }

  // A local repair cannot satisfy the gate for the committed project, even before selection.
  writeFileSync(join(b, "t3.json"), ci);
  await assert.rejects(epic.body({ root, task: "build" }, { id: "nocheck" }).run(), /b at .*t3.json has no script named ci/);
  assert.deepEqual(calls, []);
  assert.equal(git(root, "branch", "--list", "epic/nocheck"), "");
  const base = commit(b);

  const folder = join(root, "engineering", "system", "rules");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "test.md"), "When:   ");
  commit(root);
  await assert.rejects(epic.body({ root, task: "build" }, { id: "invalid" }).run(), /When:/);
  assert.deepEqual(calls, []);
  assert.equal(git(root, "branch", "--list", "epic/invalid"), "");
  await epic.onEnd({}, { id: "invalid", outcome: "stopped" }).run();
  writeFileSync(join(folder, "test.md"), "When: testing");
  commit(root);

  writeFileSync(join(a, "t3.json"), "{}");
  const begun = "private owner decision";
  await epic.body({ root, task: "build", begun, ciCycles: 7, reviews: 4, approvePlan: true, planReviewers: [] }, { id: "selected" }).run();
  // Ask before validating an incomplete plan or scouting more repositories. Only a runnable plan reaches approval.
  assert.deepEqual(calls.filter(([name]) => name !== "summary").map(([name]) => name), [
    "select-1", "select-2", "scout-a", "plan-1", "owner-1", "plan-2", "owner-2", "plan-3", "plan-4", "scout-b", "plan-5", "owner-3",
  ]);
  const seen = Object.fromEntries(calls);
  assert.ok(seen["plan-1"].brief.includes(begun));
  assert.equal(loop.begun, begun);
  for (const publicText of [loop.task, seen.summary.brief, seen["owner-3"].data.body]) assert.ok(!publicText.includes(begun));
  for (const name of ["select-2", "plan-1", "plan-2", "plan-3", "plan-4", "plan-5"]) assert.equal(seen[name].thread, "architect");
  assert.match(seen["plan-1"].brief, /7 full CI cycles and 4 reviews/);
  assert.match(seen["owner-1"].data.body, /Who owns the missing guide/);
  assert.match(seen["plan-2"].brief, /Use b/);
  assert.match(seen["owner-2"].data.body, /Should b publish it/);
  assert.match(seen["plan-4"].brief, /no repository a task/);
  assert.match(seen["plan-5"].brief, /scout-b/);
  assert.equal(seen["owner-3"].kind, "plan");
  for (const [name, project] of [["scout-a", a], ["scout-b", b]]) {
    const { workspace } = seen[name];
    assert.equal(seen[name].project, project);
    assert.notEqual(workspace.worktreePath, project);
    assert.equal(readFileSync(join(workspace.worktreePath, "t3.json"), "utf8"), ci);
    assert.equal(git(workspace.worktreePath, "branch", "--show-current"), "epic/selected");
  }
  assert.equal(loop.worktree, seen["scout-b"].workspace.worktreePath);
  assert.equal(loop.base, base);
  assert.ok(!records.has("children/review-loop/selected/build/b"));
  assert.equal(git(loop.worktree, "rev-parse", "HEAD"), base);
  assert.notEqual(git(b, "rev-parse", "HEAD"), base);
  assert.equal(git(join(owner, "c"), "branch", "--list", "epic/selected"), "");
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(tmp, { recursive: true, force: true });
}
