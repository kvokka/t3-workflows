// Run the program body through the real worktree, child result, stand and fast-forward steps.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, replay, fakeStep, assertReviewBrief, records } from "./test-runtime.mjs";

const history = replay();
const scenario = async (cancelled) => {
  records.clear();
  const dir = mkdtempSync(join(tmpdir(), "program-flow-"));
  const root = join(dir, "o", "product");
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
    history.journal.clear();
    const runs = [];
    writeFileSync(join(dir, "t3"), `#!/bin/sh
test "$*" = "workflow show build --json" || exit 1
cat "$HOME/cleanup"
`, { mode: 0o755 });
    const cleanup = (status) => writeFileSync(join(dir, "cleanup"), JSON.stringify({
      run: { status: "cancelled" }, steps: [{ name: "onEnd", status }],
    }));
    const limits = { ciCycles: 5, reviews: 2 };
    let checked;
    Object.assign(T3, {
      stop: (reason) => Effect.fail(new Error(reason)),
      ask: (name, { data, choices }) => Effect.sync(() => {
        assert.equal(name, "owner-merge-1");
        assert.deepEqual(choices.map((c) => c.value), ["again", "stop"]);
        assert.ok(data.body.includes(checked));
        assert.match(data.body, /Enable test access at https:\/\/example.org\/settings/);
        assert.notEqual(git(root, "rev-parse", "program/parent"), checked);
        writeFileSync(join(dir, "access"), checked);
        return { value: { choice: "again" } };
      }),
      agent: history.agent((name, { brief }) => {
        if (name === "milestone-1-review-1") {
          assertReviewBrief(brief);
          assert.match(brief, /Export orders/);
          assert.match(brief, /to run: `export`, `owner's orders`/);
          return { outcome: "done", value: { findings: [] } };
        }
        assert.equal(name, "milestone-1");
        return { outcome: "done", thread: "plan", value: {
          done: false, title: "Export", task: "Export orders", note: "",
          e2e: { write: "", run: { mode: "named", names: ["export", "owner's orders"] } },
        } };
      }),
      runs: () => Effect.succeed(runs),
      start: ({ name }, input, { key }) => Effect.sync(() => {
        if (name === "program") {
          assert.equal(input.milestone, 2);
          assert.equal(input.chain, "parent");
          assert.equal(key, "parent/m2/parent");
          assert.match(input.report, /exited 75[\s\S]*end-to-end tests pass/);
          return { runId: "next" };
        }
        assert.equal(name, "review-loop");
        const { ciCycles, reviews } = input;
        assert.deepEqual({ ciCycles, reviews }, limits);
        assert.deepEqual(input.waited, { run: "parent", tag: "m1", key });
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
        records.set("run-results/build", { disposition: "passed", outcome: "reviewed", branch: git(worktree, "branch", "--show-current"), worktree, score: 10, head: checked, summary: "" });
        runs.push({ id: "build", title: "Build", key, status: cancelled ? "cancelled" : "completed", endedAt: "then" });
        return { runId: "build" };
      }),
    });
    const { default: program } = await import("../program.mjs");
    const run = () => history.run(program.body({ root, base: "feature", goal: "Export orders", epic: limits }, { id: "parent" }));
    if (cancelled) {
      cleanup("failed");
      await assert.rejects(run(), /Cleanup failed/);
      cleanup("completed");
      await assert.rejects(run(), /build cancelled without an accepted result.*Not merged/);
      assert.equal(records.get("run-results/build").disposition, "passed");
      assert.equal(git(root, "rev-parse", "program/parent"), git(root, "rev-parse", "feature"));
      assert.ok(!history.journal.has("next"));
      assert.equal(runs.length, 1);
      return;
    }
    const result = await run();
    assert.equal(result.choice, "merge");
    assert.equal(result.next, "next");
    assert.equal(git(root, "rev-parse", "program/parent"), checked);
    assert.equal(records.get("program/parent/m1").fell, false);
    assert.ok(![...records.keys()].some((key) => key.startsWith("stands/")));
    // The next build was interrupted on its own branch. Recovery must shelve its edits before
    // the architect and the replacement loop read the work that remains.
    const worktree = records.get("run-results/build").worktree;
    git(worktree, "switch", "-qc", "milestone/parent-m2");
    writeFileSync(join(worktree, "unfinished"), "pending");
    const steps = [];
    T3.step = fakeStep((name, _, body) => (steps.push(name), body));
    T3.runs = ({ workflow, keyPrefix }) => Effect.succeed(workflow === "review-loop" && keyPrefix === "parent/m"
      ? [{ workflow, key: "parent/m2", id: "interrupted", status: "cancelled", endedAt: "then" }] : []);
    let stash;
    T3.agent.try = (name, { brief }) => {
      assert.equal(name, "milestone-1");
      assert.equal(git(worktree, "branch", "--show-current"), "program/parent");
      stash = git(worktree, "rev-parse", "stash");
      assert.match(brief, /Milestone 2 did not end/);
      assert.ok(brief.includes(stash));
      return Effect.succeed({ outcome: "done", thread: "planner", value: {
        done: false, title: "Finish", task: "Finish the export", note: "",
      } });
    };
    T3.start = ({ name }, input, { key }) => {
      assert.equal(name, "review-loop");
      assert.equal(key, "parent/m2.2");
      assert.equal(input.worktree, worktree);
      assert.ok(input.task.includes(stash));
      return Effect.fail(new Error("cut at replacement build"));
    };
    await assert.rejects(program.body({ root, goal: "Export orders", program: "parent", epic: { planReviewers: [] } },
      { id: "recovery" }).run(), /cut at replacement build/);
    assert.deepEqual(steps.filter((n) => ["resume", "setup"].includes(n)), ["resume", "setup"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const { HOME, TMPDIR, PATH } = process.env;
for (const cancelled of [true, false]) {
  await scenario(cancelled);
  Object.assign(process.env, { HOME, PATH });
  if (TMPDIR) process.env.TMPDIR = TMPDIR;
  else delete process.env.TMPDIR;
}
