// Run the program body through the real worktree, child result, stand and fast-forward steps.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertReviewBrief, records } from "./test-runtime.mjs";

const dir = mkdtempSync(join(tmpdir(), "program-flow-"));
const root = join(dir, "o", "product");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
try {
  process.env.HOME = process.env.TMPDIR = dir;
  process.env.PATH = `${dir}:${process.env.PATH}`;
  writeFileSync(join(dir, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  mkdirSync(root, { recursive: true });
  git(root, "init", "-qb", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "t@example.org");
  writeFileSync(join(root, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
  git(root, "add", "t3.json");
  git(root, "commit", "-qm", "base");
  // Only the requested base has a usable gate. The main checkout has a different, invalid map.
  git(root, "branch", "feature");
  writeFileSync(join(root, "epic.json"), "{}");
  writeFileSync(join(root, "t3.json"), "{}");
  git(root, "add", "epic.json", "t3.json");
  git(root, "commit", "-qm", "other project state");
  const runs = [];
  const limits = { ciCycles: 5, reviews: 2, passScore: 0 };
  let checked;
  Object.assign(T3, {
    ask: (name, { data, choices }) => Effect.sync(() => {
      assert.equal(name, "owner-merge-1");
      assert.deepEqual(choices.map((c) => c.value), ["again", "stop"]);
      assert.ok(data.body.includes(checked));
      assert.match(data.body, /Enable test access at https:\/\/example.org\/settings/);
      assert.notEqual(git(root, "rev-parse", "program/parent"), checked);
      writeFileSync(join(dir, "access"), checked);
      return { value: { choice: "again" } };
    }),
    agent: { try: (name, { brief }) => {
      if (name === "milestone-1-review-1") {
        assertReviewBrief(brief);
        assert.match(brief, /Export orders/);
        assert.match(brief, /to run: `export`, `owner's orders`/);
        return Effect.succeed({ outcome: "done", value: { findings: [] } });
      }
      assert.equal(name, "milestone-1");
      return Effect.succeed({ outcome: "done", thread: "plan", value: {
        done: false, title: "Export", task: "Export orders", note: "",
        e2e: { write: "", run: { mode: "named", names: ["export", "owner's orders"] } },
      } });
    } },
    runs: () => Effect.succeed(runs),
    start: ({ name }, input, { key }) => Effect.sync(() => {
      if (name === "program") {
        assert.equal(input.milestone, 2);
        assert.match(input.report, /exited 75[\s\S]*end-to-end tests pass/);
        return { runId: "next" };
      }
      assert.equal(name, "review-loop");
      const { ciCycles, reviews, passScore } = input;
      assert.deepEqual({ ciCycles, reviews, passScore }, limits);
      assert.deepEqual(input.waited, { run: "parent", tag: "m1" });
      const { worktree } = input;
      const scripts = [
        { name: "ci", command: "true" },
        { name: "stack-up", command: `test -f "$TMPDIR/access" || { echo 'Enable test access at https://example.org/settings' >&2; exit 75; }
          test -f "$TMPDIR/stopped" && test "$(git rev-parse HEAD)" = "$(cat "$TMPDIR/access")"` },
        { name: "stack-down", command: 'touch "$TMPDIR/stopped"' },
        { name: "stack-e2e", command: `test -f t3.json && sh -c 'test "$#" = 2 && test "$1" = export && test "$2" = "$0"' "owner's orders"` },
      ];
      writeFileSync(join(worktree, "t3.json"), JSON.stringify({ scripts }));
      git(worktree, "add", "t3.json");
      git(worktree, "commit", "-qm", "export");
      checked = git(worktree, "rev-parse", "HEAD");
      records.set("run-results/build", { disposition: "passed", outcome: "reviewed", branch: git(worktree, "branch", "--show-current"), worktree, head: checked, summary: "" });
      runs.push({ id: "build", key, status: "completed", endedAt: "then" });
      return { runId: "build" };
    }),
  });
  const { default: program } = await import("../program.mjs");
  const result = await program.body({ root, base: "feature", goal: "Export orders", epic: limits }, { id: "parent" }).run();
  assert.equal(result.choice, "merge");
  assert.equal(result.next, "next");
  assert.equal(git(root, "rev-parse", "program/parent"), checked);
  assert.equal(records.get("program/parent/m1").fell, false);
  assert.ok(![...records.keys()].some((key) => key.startsWith("stands/")));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
