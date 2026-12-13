// Selection and expansion through the epic body, with temporary repositories and T3 stand-ins.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "scout-"));
const owner = join(tmp, "o");
const root = join(owner, "root");
const calls = [];
const plan = { title: "build", root: "", criteria: ["1. Built"], seams: [], repos: [{ repo: "b", task: "build", done: "built", rules: [] }] };
Object.assign(T3, {
  subject: () => Effect.void,
  ask: (name, options) => {
    calls.push([name, options]);
    return Effect.succeed({ value: options.kind === "plan" ? { choice: "approve" } : { choice: "answer", reason: "Use b" } });
  },
  stop: (reason) => Effect.fail(new Error(reason)),
  agent: { try: (name, options) => {
    calls.push([name, options]);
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
  mkdirSync(owner);
  for (const name of ["root", "a", "b", "c", "d", "e", "f"]) {
    const cwd = join(owner, name);
    mkdirSync(cwd);
    const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
    git("init", "-qb", "main");
    git("config", "core.hooksPath", "/dev/null");
    writeFileSync(join(cwd, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
    git("add", "t3.json");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-qm", "initial");
  }
  const repos = { root: { path: "." } };
  for (const name of ["a", "b", "c", "d", "e", "f"]) repos[name] = { path: `../${name}`, about: name };
  writeFileSync(join(root, "epic.json"), JSON.stringify({ repos }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("add", "epic.json");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "map");
  const { default: epic } = await import("../epic.mjs");
  const folder = join(root, "engineering", "system", "rules");
  mkdirSync(folder, { recursive: true });
  const commit = () => {
    git("add", "engineering");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "topic");
  };
  writeFileSync(join(folder, "test.md"), "When:   ");
  commit();
  await assert.rejects(epic.body({ root, task: "build", worktrees: { root } }, { id: "invalid" }).run(), /When:/);
  assert.deepEqual(calls.splice(0).map(([name]) => name), ["summary"]);
  await epic.onEnd({}, { id: "invalid", outcome: "stopped" }).run();
  writeFileSync(join(folder, "test.md"), "When: testing");
  commit();
  await assert.rejects(epic.body({ root, task: "build", ciCycles: 7, reviews: 4, approvePlan: true, planReviewers: [], worktrees: { root, b: tmp } }, { id: "selection" }).run(), /no worktree/);
  // Ask before validating an incomplete plan or scouting more repositories. Only a runnable plan reaches approval.
  assert.deepEqual(calls.filter(([name]) => name !== "summary").map(([name]) => name), [
    "select-1", "select-2", "scout-a", "plan-1", "owner-1", "plan-2", "owner-2", "plan-3", "plan-4", "scout-b", "plan-5", "owner-3",
  ]);
  const seen = Object.fromEntries(calls);
  for (const name of ["select-2", "plan-1", "plan-2", "plan-3", "plan-4", "plan-5"]) assert.equal(seen[name].thread, "architect");
  assert.match(seen["plan-1"].brief, /7 full CI cycles and 4 reviews/);
  assert.match(seen["owner-1"].data.body, /Who owns the missing guide/);
  assert.match(seen["plan-2"].brief, /Use b/);
  assert.match(seen["owner-2"].data.body, /Should b publish it/);
  assert.match(seen["plan-4"].brief, /no repository a task/);
  assert.match(seen["plan-5"].brief, /scout-b/);
  assert.equal(seen["owner-3"].kind, "plan");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
