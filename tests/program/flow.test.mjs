// Run the program body through the real worktree, child result, stand and fast-forward steps.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { commands, fakeAgent, fakeStart, git, refused, replay, fakeStep, assertReviewBrief, records } from "../support/runtime.mjs";
import { fakeGitHub } from "../support/github.mjs";
import { GATE, sandbox } from "../support/repos.mjs";

// GitHub: the program's issue with the milestones under it. While `offline`, no call gets through.
const url = "https://github.com/o/product";
const issue = url + "/issues/1";
let hub, offline;
commands.on = (file, args) => file === "node" && args[0].endsWith("usage.mjs") ? refused("PRIVATE-usage") : undefined;

const history = replay();
const { HOME, TMPDIR, PATH } = process.env;
const limits = { ciCycles: 5, reviews: 2 };
const deferred = { qa: [{ id: "download", action: "Verify UTF-8 download" }], e2e: { write: "", run: { mode: "named", names: ["legacy_csv"] } } };
T3.stop = (reason) => Effect.fail(new Error(reason));
const { default: program } = await import("../../workflows/program.mjs");
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { settledAt } = await import("../../workflows/src/program/told.mjs");
const { resumeOf } = await import("../../workflows/src/program/resume.mjs");
// The program of the scenario under way: its folder and its root, the runs T3 lists, the commit its build made and the
// input of its next run. The folder stays until the next scenario starts: the test after a scenario goes on with it.
let dir, root, runs, checked, successor, remove = () => {};
const leave = () => {
  remove();
  Object.assign(process.env, { HOME, PATH });
  if (TMPDIR) process.env.TMPDIR = TMPDIR;
  else delete process.env.TMPDIR;
};
after(leave);
// A program whose first build ends as `status`, in a project with a stand or without one: gives its run.
const scenario = (status, missingStand = false) => {
  leave();
  records.clear();
  hub = fakeGitHub(url);
  hub.issue(issue, { title: "Export" });
  hub.on = (args, go) => offline ? refused("offline") : go();
  offline = false;
  const made = sandbox("program-flow");
  [dir, remove] = [made.dir, made.cleanup];
  root = made.repo("product", { files: { "t3.json": GATE }, origin: true });
  process.env.TMPDIR = dir;
  process.env.PATH = `${dir}:${process.env.PATH}`;
  // Only the requested base has a usable gate. The main checkout has a different, invalid map.
  git(root, "branch", "feature");
  writeFileSync(join(root, "epic.json"), "{}");
  writeFileSync(join(root, "t3.json"), "{}");
  git(root, "add", "epic.json", "t3.json");
  git(root, "commit", "-qm", "other project state");
  history.journal.clear();
  runs = [];
  writeFileSync(join(dir, "t3"), `#!/bin/sh
test "$*" = "workflow show build --json" || exit 1
cat "$HOME/cleanup"
`, { mode: 0o755 });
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
    agent: history.agent((name, { brief }) => {
      if (name === "milestone-1-review-1") {
        assertReviewBrief(brief);
        assert.match(brief, /Export orders/);
        if (!missingStand) assert.match(brief, /to run: `export`, `owner's orders`/);
        return { outcome: "done", value: { findings: [] } };
      }
      assert.equal(name, "milestone-1");
      return { outcome: "done", value: {
        done: false, title: "Export", task: "Export orders", note: "",
        ...(missingStand ? deferred : { e2e: { write: "", run: { mode: "named", names: ["export", "owner's orders"] } } }),
      } };
    }),
    runs: () => Effect.succeed(runs),
    start: fakeStart(({ name }, input, { key }) => {
      if (name === "program") {
        assert.equal(input.milestone, 2);
        assert.equal(input.chain, "parent");
        assert.equal(key, "parent/m2/parent");
        if (missingStand) {
          assert.match(input.report, /not checked.*stack-up/);
          successor = input;
        } else assert.match(input.report, /exited 75[\s\S]*end-to-end tests pass/);
        return { runId: "next" };
      }
      assert.equal(name, "review-loop");
      const { ciCycles, reviews } = input;
      assert.deepEqual({ ciCycles, reviews }, limits);
      assert.deepEqual(input.waited, { run: "parent", tag: "m1", key });
      const { worktree } = input;
      assert.equal(input.branch, "milestone/parent-m1");
      assert.equal(input.base, git(root, "rev-parse", "program/parent"));
      if (status === "stopped") git(worktree, "switch", "-qc", "personal-work");
      const scripts = [
        { name: "ci", command: "true" },
        { name: "stack-up", command: `test -f "$TMPDIR/access" || { echo 'Enable test access at https://example.org/settings' >&2; exit 75; }
            test -f "$TMPDIR/stopped" && test "$(git rev-parse HEAD)" = "$(cat "$TMPDIR/access")"` },
        { name: "stack-down", command: 'touch "$TMPDIR/stopped"' },
        { name: "stack-e2e", command: `test -f t3.json && sh -c 'test "$#" = 2 && test "$1" = export && test "$2" = "$0"' "owner's orders"` },
      ];
      writeFileSync(join(worktree, "t3.json"), JSON.stringify({ scripts: missingStand ? scripts.slice(0, 1) : scripts }) + "\n");
      git(worktree, "add", "t3.json");
      git(worktree, "commit", "-qm", "export");
      checked = git(worktree, "rev-parse", "HEAD");
      const disposition = status === "stopped" ? status : "passed";
      records.set("run-results/build", { disposition, outcome: disposition, branch: git(worktree, "branch", "--show-current"), worktree, score: 10, head: checked, summary: "" });
      runs.push({ id: "build", title: "Build", key, status, endedAt: "then" });
      return { runId: "build" };
    }),
  });
  return () => history.run(program.body({ root, issue, base: "feature", goal: "Export orders", epic: limits }, { id: "parent" }));
};
// The milestone is built, checked and merged, and the run of the next one is started.
const merged = async (missingStand) => {
  const result = await scenario("completed", missingStand)();
  assert.equal(result.choice, "merge");
  assert.equal(result.next, "next");
  assert.equal(git(root, "rev-parse", "program/parent"), checked);
  assert.equal(git(root + ".git", "rev-parse", "program/parent"), checked);
  assert.equal((await settledAt(root, issue, "parent", 1).run()).fell, missingStand);
  assert.ok(![...records.keys()].some((key) => key.startsWith("stands/")));
  // The usage count failed: the report on the program's issue names its step and keeps its output out.
  assert.match(hub.issues.get(issue).comments.at(-1).body, /^## Milestone 1 merged[^]*Usage count failed.*\[usage-1\].*run=parent/);
  assert.ok(!hub.calls.join("\n").includes("PRIVATE-usage"));
};

test("a build cancelled without an accepted result is not merged, and is told only once its cleanup has ended", async () => {
  const run = scenario("cancelled");
  const cleanup = (status) => writeFileSync(join(dir, "cleanup"), JSON.stringify({
    run: { status: "cancelled" }, steps: [{ name: "onEnd", status }],
  }));
  cleanup("failed");
  await assert.rejects(run(), /Cleanup failed/);
  cleanup("completed");
  await assert.rejects(run(), /build cancelled without an accepted result.*Not merged/);
  assert.equal(git(root, "rev-parse", "program/parent"), git(root, "rev-parse", "feature"));
  assert.ok(!history.journal.has("next"));
  assert.equal(runs.length, 1);
});

test("a build that ended on another branch than its milestone's is not merged, and the branch it left stays", async () => {
  const run = scenario("stopped");
  await assert.rejects(run(), /Expected milestone.*personal-work/);
  assert.equal(git(root, "rev-parse", "personal-work"), checked);
  assert.equal(git(root, "rev-parse", "program/parent"), git(root, "rev-parse", "feature"));
  assert.ok(!history.journal.has("diff-1"));
});

test("a milestone of a project without a stand is merged with its checks not made, which the next run is told", async () => {
  await merged(true);
});

test("the run of the next milestone of that program plans with the checks left over, and a repair the owner drops leaves the accepted work", async () => {
  T3.runs = ({ workflow }) => Effect.succeed(workflow === "review-loop" ? runs.map((r) => ({ ...r, workflow })) : []);
  const recover = () => resumeOf("parent", "program/parent", root, "feature", issue, [], "recovery").run();
  assert.deepEqual((await recover()).deferred, deferred);
  history.journal.clear();
  T3.agent = history.agent((name, { brief }) => {
    if (name === "milestone-2") assert.match(brief, /Missing CSV check/);
    else assert.ok(brief.includes(JSON.stringify(deferred)), name);
    if (name === "milestone-1") return { outcome: "done", value: {
      done: true, note: "Export", coverage: [{ criterion: "Export", repo: "root", file: "t3.json", line: 1 }],
    } };
    if (name === "completion-1") return { outcome: "done", value: { gaps: ["Missing CSV check"] } };
    if (name.startsWith("milestone-2-review-")) return { outcome: "done", value: { findings: [] } };
    return { outcome: "done", value: {
      done: false, title: "Verify", task: "Repair the stand", note: "", ...deferred,
      qa: [...deferred.qa, { id: "preview", action: "Preview the report" }],
    } };
  });
  // The owner drops a repair attempt with extra checks. Only the accepted work remains.
  T3.ask = () => Effect.succeed({ value: { choice: "drop" } });
  T3.start = fakeStart(({ name }, input, { key }) => {
    if (name === "program") {
      assert.equal(input.milestone, 3);
      return { runId: "third" };
    }
    assert.equal(name, "review-loop");
    assert.doesNotMatch(input.task, /legacy_csv|UTF-8 download/);
    writeFileSync(join(input.worktree, "repair"), "attempt");
    git(input.worktree, "add", "repair");
    git(input.worktree, "commit", "-qm", "repair");
    records.set("run-results/repair", { ...records.get("run-results/build"), branch: input.branch, head: git(input.worktree, "rev-parse", "HEAD") });
    runs.push({ id: "repair", title: "Repair", key, status: "completed", endedAt: "then" });
    return { runId: "repair" };
  });
  assert.equal((await history.run(program.body(successor, { id: "next" }))).choice, "drop");
  assert.equal(git(root, "rev-parse", "program/parent"), checked);
  const dropped = await recover();
  assert.deepEqual([dropped.milestone, dropped.deferred], [3, deferred]);
});

test("a milestone whose stand comes up only after the owner helped is merged once its tests pass there, and the stand is down", async () => {
  await merged(false);
});

// The next build was interrupted on its own branch. Recovery must shelve its edits before
// the architect and the replacement loop read the work that remains.
test("a next build of that program cut off on its own branch is shelved, and a replacement loop takes its work without a private word in public", async () => {
  const worktree = records.get("run-results/build").worktree;
  git(worktree, "switch", "-qc", "milestone/parent-m2");
  writeFileSync(join(dir, "t3"), `#!/bin/sh
case "$*" in
  "workflow show interrupted --json") echo '{"run":{"status":"cancelled","endedAt":"then"},"steps":[{"name":"onEnd","status":"completed"}]}' ;;
  "workflow show recovery --json") echo '{"run":{"endedAt":null}}' ;;
  *) exit 1 ;;
esac`);
  T3.step = fakeStep((name, _, body) => name === "keep-answer-1" ? Effect.andThen(body, Effect.fail(new Error("cancel after answer"))) : body);
  T3.agent = fakeAgent(() => {
    writeFileSync(join(worktree, "unfinished"), "pending");
    return { outcome: "done", value: {
      status: "blocked", question: "Which file?", report: "x".repeat(6100) + "last detail", observations: [],
    } };
  });
  T3.ask = () => Effect.succeed({ value: { choice: "answer", reason: "private-csv" } });
  offline = true;
  await assert.rejects(loop.body({ project: root, worktree, task: "Export orders" }, { id: "interrupted" }).run(), /cancel after answer/);
  offline = false;
  // The program's run that was cut off had opened the milestone's issue.
  hub.issue(url + "/issues/3", { title: "Milestone 2: Finish", body: "<!-- t3 program parent m2 -->", viewerDidAuthor: true, parent: issue });
  const steps = [];
  T3.step = fakeStep((name, _, body) => {
    steps.push(name);
    return name === "loop-2" ? Effect.fail(new Error("cut at replacement build")) : body;
  });
  const prior = records.get("review-loop/runs/interrupted");
  const stand = ["owner/e2e-write-2", "owner/e2e-fix-2-1", "owner/stand-fix-2-1", "owner/e2e-write-20", "other/e2e-write-2"]
    .map((key, i) => {
      const id = "stand" + i;
      records.set("review-loop/runs/" + id, { ...prior, history: ["stand detail"], answers: ["private-" + id] });
      return { key, id };
    });
  T3.runs = ({ workflow, keyPrefix, tag }) => Effect.succeed(
    workflow === "program" && tag === "program-parent" ? [{ id: "owner", endedAt: "then" }]
      : workflow === "review-loop" && tag === "m2" ? stand
      : workflow === "review-loop" && keyPrefix === "parent/m"
        ? [{ workflow, key: "parent/m2", id: "interrupted", status: "cancelled", endedAt: "then" }] : []);
  let stash, next;
  T3.agent = fakeAgent((name, { brief }) => {
    assert.equal(name, "milestone-1");
    assert.equal(git(worktree, "branch", "--show-current"), "program/parent");
    stash = git(worktree, "rev-parse", "stash");
    assert.match(brief, /Milestone 2 did not end/);
    assert.ok(brief.includes(stash));
    assert.doesNotMatch(brief, /git stash apply|Who takes it over/);
    assert.match(brief, /last detail.*Which file\?.*private-csv.*review-loop\/runs\/interrupted/s);
    return { outcome: "done", value: {
      done: false, title: "Finish", task: "Finish the export", note: "",
    } };
  });
  T3.start = fakeStart(({ name }, input, { key }) => {
    assert.equal(name, "review-loop");
    assert.equal(key, "parent/m2.2");
    assert.equal(input.worktree, worktree);
    assert.ok(input.begun.includes(stash));
    for (const i of [0, 1, 2]) assert.ok(input.begun.includes("private-stand" + i));
    assert.doesNotMatch(input.begun, /private-stand[34]/);
    assert.doesNotMatch(input.task, /private-/);
    next = input;
    return { runId: "replacement" };
  });
  await assert.rejects(program.body({ root, goal: "Export orders", program: "parent", epic: { planReviewers: [] } },
    { id: "recovery" }).run(), /cut at replacement build/);
  assert.deepEqual(steps.filter((n) => ["resume", "setup"].includes(n)), ["resume", "setup"]);
  assert.equal(next.issue, url + "/issues/3");
  hub.calls.length = 0;
  T3.ask = (_, { data }) => {
    assert.ok(data.body.includes(worktree) && data.body.includes("format ready"));
    return Effect.succeed({ value: { choice: "answer", reason: "French" } });
  };
  T3.agent = fakeAgent((name, { brief }) => {
    if (name === "summary") {
      assert.doesNotMatch(brief, /private-stand|private-csv|last detail/);
      return { outcome: "done", value: "Exported" };
    }
    assert.match(brief, /Finish the export.*last detail.*private-csv/s);
    if (name === "coder-1") assert.match(brief, /git stash apply --index <stash>/);
    else assert.doesNotMatch(brief, /git stash apply/);
    const value = name === "coder-1" ? { status: "blocked", report: "format ready", question: "Which language?" }
      : name === "coder-2" ? { status: "done", report: "built" } : { score: 10, findings: [], review: "verified" };
    return { outcome: "done", value: { ...value, observations: [] } };
  });
  assert.equal((await loop.body(next, { id: "replacement" }).run()).disposition, "passed");
  const publicText = hub.calls.join("\n");
  assert.match(publicText, /issue comment.*Which language\?/s);
  assert.doesNotMatch(publicText, /private-stand|private-csv|last detail|format ready/);
  assert.ok(!publicText.includes(worktree));
});
