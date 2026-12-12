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
  stop: (reason) => Effect.fail(new Error(reason)),
  agent: { try: (name, options) => {
    calls.push([name, options]);
    const value = name === "select-1" ? { repos: ["unknown"] }
      : name === "select-2" ? { repos: ["a"] }
      : name.startsWith("scout-") ? { involved: true, digest: name }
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
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-qm", "initial");
  }
  writeFileSync(join(root, "epic.json"), JSON.stringify({ repos: Object.fromEntries(["a", "b", "c", "d", "e", "f"].map((name) => [name, { path: `../${name}`, about: name }])) }));
  const { default: epic } = await import("../epic.mjs");
  await assert.rejects(epic.body({ root, task: "build", ciCycles: 7, reviews: 4, planReviewers: [], worktrees: { root, b: tmp } }, { id: "selection" }).run(), /no worktree/);
  assert.deepEqual(calls.filter(([name]) => name !== "summary").map(([name]) => name), ["select-1", "select-2", "scout-a", "plan-1", "scout-b", "plan-2"]);
  assert.equal(calls[1][1].thread, "architect");
  assert.equal(calls[3][1].thread, "architect");
  assert.match(calls[3][1].brief, /7 full CI cycles and 4 reviews/);
  assert.match(calls[5][1].brief, /scout-b/);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
