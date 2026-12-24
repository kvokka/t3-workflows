// The test writer and startup repair both move the root before deployment.
// The E2E repair leaves the deployed system intact and runs the tests again.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeStart, fakeStep, git, records, replay } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { dir, cleanup } = sandbox("stand-retry");
after(cleanup);
process.env.TMPDIR = dir;
const root = join(dir, "o", "shop");
const api = join(dir, "o", "api");
const branch = "milestone/order-m1";
const history = replay();
const { settle } = await import("../../workflows/src/program/merge.mjs");
const { checkOf } = await import("../../workflows/src/program/stand.mjs");
const { standUp, stopStands } = await import("../../workflows/src/program/stack.mjs");
process.env.PATH = dir + ":" + process.env.PATH;
// GitHub, played: issues without comments or parts, and every comment and close taken.
writeFileSync(join(dir, "gh"), `#!/bin/sh
test "$1" != api || echo '{"data":{"resource":{"comments":{"nodes":[],"pageInfo":{"hasNextPage":false}},"subIssues":{"nodes":[]}}}}'
`, { mode: 0o755 });
process.env.GH_TOKEN = "synthetic";
mkdirSync(root, { recursive: true });
git(root, "init", "-qb", branch);
const commit = (file, text) => {
  writeFileSync(join(root, file), text);
  git(root, "add", file);
  git(root, "commit", "-qm", file);
  return git(root, "rev-parse", "HEAD");
};
const restricted = 'test -z "$GH_TOKEN$GITHUB_TOKEN" && test "$EPIC_REPO_ROOT" = "$PWD" || exit 8';
const scripts = [
  { name: "stack-build", command: `test "$GH_TOKEN" = synthetic && test "$EPIC_REPO_ROOT" = "$PWD" || exit 7
      head=$(git rev-parse HEAD)
      grep -qsx "$head" "$HOME/orders" || echo "$head" >> "$HOME/orders"` },
  { name: "stack-up", command: `${restricted}
      grep -qx "$(git rev-parse HEAD)" "$HOME/orders" && test -f stand-fix-1-1` },
  { name: "stack-down", command: restricted },
  { name: "stack-e2e", command: `${restricted}
      if test -f e2e-fix-1-1; then echo success; exit 0; fi
      echo 'first line'
      echo 'first diagnostic' >&2
      printf '%10000s' 'end of failure'
      exit 1` },
];
// The member's gate reads one file of the root: only a commit that touches it sends the member through CI again.
commit("epic.json", JSON.stringify({ repos: { root: { path: "." }, api: { path: "../api", sharedChecks: ["e2e-write-2"] } } }));
const head = commit("t3.json", JSON.stringify({ scripts }));
mkdirSync(api, { recursive: true });
git(api, "init", "-qb", branch);
const command = 'echo "$EPIC_ROOT_SHA" >> "$HOME/pairs"; test "$(git -C "$EPIC_ROOT" rev-parse HEAD)" = "$EPIC_ROOT_SHA" && test ! -e "$EPIC_ROOT/e2e-write-2"';
writeFileSync(join(api, "t3.json"), JSON.stringify({ scripts: [{ name: "ci", command }, { name: "ci-fix", command: "exit 5" }] }));
git(api, "add", ".");
git(api, "commit", "-qm", "gate");
const member = { repo: "api", path: api, worktree: api, head: git(api, "rev-parse", "HEAD"), rootHead: head };
const pairs = () => readFileSync(join(dir, "pairs"), "utf8").trim().split("\n");
const runs = [];
const commits = [head];
T3.runs = () => Effect.succeed(runs);
T3.start = fakeStart(({ name: workflow }, input, { key }) => {
  const id = key.split("/").at(-1);
  assert.equal(input.begun, "private decision");
  assert.doesNotMatch(input.task, /private decision/);
  if (id === "e2e-fix-1-1") {
    assert.equal(input.continue, "e2e-write-1");
    assert.equal(input.base, commits.at(-1));
    git(root, "merge-base", "--is-ancestor", commits[0], input.base);
  }
  if (id === "e2e-fix-6-1") {
    assert.equal(input.continue, undefined);
    assert.match(input.task, /stack-e2e exited 1.*runner broken.*Export.*all tests/s);
  }
  // A product diagnosis leaves the failing test and the branch intact.
  const head = id === "e2e-fix-3-1" ? git(root, "rev-parse", "HEAD") :
    commit(["e2e-write-4", "e2e-write-7"].includes(id) ? "engineering/system/rules.md" : id, id);
  commits.push(head);
  const on = git(root, "branch", "--show-current");
  assert.equal(input.branch, on);
  records.set("run-results/" + id, { disposition: "passed", outcome: "OK", summary: id, worktree: root, branch: on, score: 10, head });
  runs.push({ id, key, workflow, title: id, status: "completed", endedAt: "now" });
  return { runId: id };
});
const left = { common: "private decision", repos: { api: "other repository's report" } };
const url = "https://github.com/o/shop/issues/";
const c = { run: { id: "owner" }, input: { root }, setup: { places: { root, api }, repos: { api }, left }, issue: url + 1, ticket: url + 2,
  n: 1, m: "m1", id: "order", milestone: { title: "CSV", task: "Export", e2e: { write: "CSV", run: { mode: "all" } } },
  heads: [], shows: [], prompts: { e2e: "", "stand-red": "", "e2e-red": "{{out}}" } };
const stored = { branch, disposition: "passed", repos: [{ repo: "root", path: root, worktree: root, head }, member] };
const orders = () => readFileSync(join(dir, "orders"), "utf8").trim().split("\n");
const program = "program/order";
const writing = { ...c, branch: program, n: 2, m: "m2", heads: [], shows: [],
  milestone: { ...c.milestone, e2e: { write: "new test", run: { mode: "none" } } } };
const rebuilding = { ...c, n: 3, m: "m3", heads: [], shows: [],
  milestone: { ...c.milestone, e2e: { write: "", run: { mode: "all" } } } };
const existing = { ...rebuilding, n: 6, m: "m6", heads: [], shows: [] };
const { rootHead, ...untouched } = member;
let result, rebuilt, changed, dependent, repaired;

test("the test writer and the repair of the start move the root before the stand is built, and the repair of a test runs the tests again on the stand as it is", async () => {
  result = await history.run(checkOf(c, {}, stored));
  assert.equal(result.failed, false);
  assert.equal(result.blocked, null);
  assert.deepEqual(runs.map((r) => r.id), ["e2e-write-1", "stand-fix-1-1", "e2e-fix-1-1"]);
  // The loops moved the root outside what the member's gate reads: its checked pair stands, and no CI runs.
  assert.equal(result.stored.repos[1].rootHead, head);
  await history.run(checkOf(c, {}, stored));
  await history.run(checkOf({ ...c, milestone: {} }, {}, result.stored));
  assert.ok(!existsSync(join(dir, "pairs")));
  assert.deepEqual(orders(), commits.slice(0, 3));
  const report = c.shows.at(-1);
  const logs = [...report.matchAll(/`([^`]+stack-e2e[^`]+)`/g)].map((m) => m[1]);
  assert.equal(new Set(logs).size, 4);
  const read = (suffix) => readFileSync(logs.find((file) => file.endsWith(suffix)), "utf8");
  assert.match(read("stack-e2e.out"), /^first line[^]*end of failure$/);
  assert.match(read("stack-e2e.log"), /^first diagnostic/);
  assert.equal(read("again.out"), "success\n");
  await stopStands("owner").run();
  const preview = await history.run(standUp(c, result.stored, "1"));
  assert.equal(preview.up.code, 0);
  assert.deepEqual(orders(), commits);
  await stopStands("owner").run();
});

test("a writer alone can break a member, with no stand to judge the build, and the owner decides", async () => {
  for (const repo of [root, api]) git(repo, "branch", program);
  const previous = commits.at(-1);
  const failed = await history.run(checkOf(writing, {}, result.stored));
  assert.equal(failed.stored.disposition, "failed");
  assert.ok(!history.journal.has("stand-build-2-1"));
  assert.equal(failed.stored.repos[1].rootHead, head);
  assert.match(failed.stored.outcome, /api .*failed CI with root/);
  assert.deepEqual(pairs(), [commits.at(-1)]);
  let asked = false;
  const settled = await history.run(settle({
    ...writing, ...failed, round: 0, outcome: failed.stored.outcome,
    passed: failed.stored.disposition === "passed", fell: failed.failed || !!failed.blocked,
    publish: () => Effect.succeed(""), status: () => Effect.void,
    asking: () => Effect.sync(() => (asked = true, { value: { choice: "drop" } })),
  }));
  assert.ok(asked);
  assert.equal(settled.choice, "drop");
  assert.equal(git(root, "rev-parse", program), previous);
});

test("the next epic builds the root again alone, its untouched member is checked once more, and tests whose reply was lost do not run twice", async () => {
  for (const repo of [root, api]) git(repo, "switch", "-qc", "epic/original");
  const broken = commit("t3.json", JSON.stringify({ scripts: scripts.map((s) =>
    s.name === "stack-e2e" ? { ...s, command: `echo run >> "$HOME/calls"
      if test -e "$EPIC_STATE/order"; then echo OK; exit 0; fi
      touch "$EPIC_STATE/order"
      echo 'fail: missing order'
      exit 1` } : s) }));
  const comparison = { description: "Export adds headers", head: member.head, base: "a".repeat(40),
    format: "txt", folder: dir, before: "b".repeat(64), after: "c".repeat(64) };
  const original = { branch: "epic/original", disposition: "passed",
    repos: [{ ...stored.repos[0], head: broken }, { ...member, rootHead: broken, comparison }] };
  // Lose the reply after the command changed the order but before T3 recorded the step.
  const journal = T3.step;
  T3.step = fakeStep((name, options, body) => journal(name, options, name !== "e2e-3-1" ? body :
    Effect.andThen(body, Effect.fail(new Error("lost E2E reply")))));
  await assert.rejects(history.run(checkOf(rebuilding, {}, original)), /lost E2E reply/);
  T3.step = journal;
  assert.ok(!history.journal.has("e2e-3-1"));
  const output = join(dir, ".t3/workflow-files/owner/stand-original/3-1/stack-e2e.out");
  assert.equal(readFileSync(output, "utf8"), "fail: missing order\n");
  const selected = { ...rebuilding.milestone, e2e: { write: "", run: { mode: "named", names: ["export"] } } };
  await assert.rejects(history.run(checkOf({ ...rebuilding, milestone: selected }, {}, original)), /selection for e2e-3-1/);
  rebuilt = await history.run(checkOf(rebuilding, {}, original, () => Effect.sync(() => {
    assert.equal(runs.at(-1).id, "e2e-fix-3-1");
    assert.equal(git(root, "rev-parse", "HEAD"), broken);
    for (const repo of [root, api]) git(repo, "switch", "-qc", "epic/rebuilt");
    const head = commit("t3.json", JSON.stringify({ scripts }));
    const { rootHead, ...untouched } = member;
    return { built: {}, stored: { branch: "epic/rebuilt", disposition: "passed", repos: [{ ...stored.repos[0], head }, untouched] } };
  })));
  assert.equal(readFileSync(join(dir, "calls"), "utf8"), "run\n");
  assert.equal(readFileSync(output, "utf8"), "fail: missing order\n");
  assert.match(history.journal.get("e2e-3-1"), /exited 1: fail: missing order/);
  assert.equal(rebuilt.stored.disposition, "passed");
  assert.deepEqual(rebuilt.stored.repos[1].comparison, comparison);
  assert.equal(rebuilt.stored.repos[1].rootHead, git(root, "rev-parse", "HEAD"));
  assert.equal(pairs().length, 2);
  await stopStands("owner").run();
});

test("a new requirement of the test writer in the shared rules needs the plan again before more CI", async () => {
  mkdirSync(join(root, "engineering/system"), { recursive: true });
  changed = await history.run(checkOf({ ...writing, n: 4, m: "m4" }, {}, rebuilt.stored));
  assert.equal(changed.stored.disposition, "failed");
  assert.match(changed.stored.outcome, /Shared rules changed/);
  assert.equal(changed.stored.repos[1].rootHead, rebuilt.stored.repos[1].rootHead);
  assert.equal(pairs().length, 2);
});

test("an epic that was given only the root is bound by the approved rules too", async () => {
  const alone = await history.run(checkOf({ ...writing, n: 7, m: "m7" }, {}, {
    ...rebuilt.stored, repos: [changed.stored.repos[0], untouched],
  }));
  assert.equal(alone.stored.disposition, "failed");
  assert.match(alone.stored.outcome, /Shared rules changed/);
  assert.equal(pairs().length, 2);
});

test("a shared input the test writer changed sends a service outside the build through its check", async () => {
  const mapped = commit("epic.json", JSON.stringify({ repos: {
    root: { path: "." }, api: { path: "../api", sharedChecks: ["e2e-write-5"] },
  } }));
  dependent = await history.run(checkOf({ ...writing, n: 5, m: "m5" }, {}, {
    ...rebuilt.stored, repos: [{ ...rebuilt.stored.repos[0], head: mapped }, untouched],
  }));
  assert.equal(dependent.stored.repos[1].rootHead, commits.at(-1));
  assert.equal(pairs().length, 3);
});

test("tests that exist need no writer, and the repair of their runner uses the same stand and no new build", async () => {
  const runner = commit("t3.json", JSON.stringify({ scripts: scripts.map((s) => s.name === "stack-e2e"
    ? { ...s, command: "test -f e2e-fix-6-1 || { echo 'runner broken'; exit 1; }" } : s) }));
  const count = runs.length;
  repaired = await history.run(checkOf(existing, {}, {
    ...dependent.stored, repos: [{ ...dependent.stored.repos[0], head: runner }, untouched],
  }));
  assert.deepEqual(runs.slice(count).map((r) => r.id), ["e2e-fix-6-1"]);
  assert.ok(history.journal.has("e2e-6-1-again"));
  assert.deepEqual([repaired.failed, repaired.blocked, repaired.next.reworks], [false, null, 0]);
  await stopStands("owner").run();
});

test("QA and the owner's preview share the policy of the build and keep their own reports", async () => {
  T3.agent = history.agent(() => ({ outcome: "done", value: { report: "No login",
    checks: [{ id: "csv", expected: "Export", seen: "No login", state: "blocked", shot: "", bytes: 0 }] } }));
  for (const code of [0, 75, 9]) {
    const head = commit("t3.json", JSON.stringify({ scripts: scripts.map((s) => s.name === "stack-build"
      ? { ...s, command: `${s.command}\nexit ${code}` } : s) }));
    const current = { ...repaired.stored, repos: [{ ...stored.repos[0], head }, untouched] };
    for (const preview of [false, true]) {
      history.journal.clear();
      const trial = { ...existing, heads: [], shows: [], prompts: { qa: "Check CSV" },
        milestone: { title: "Export", qa: [{ id: "csv", action: "Export" }] } };
      const shown = preview ? await history.run(standUp(trial, current, "6")) :
        (await history.run(checkOf(trial, {}, current))).shown;
      assert.equal(shown.blocker?.script, code === 75 ? "stack-build" : undefined);
      assert.equal(shown.up?.code, code === 75 ? undefined : 0);
      assert.equal(history.journal.has("qa-6-1"), !preview && code !== 75);
      assert.equal(records.has("stands/owner/rebuilt"), code !== 75);
      if (code === 9) assert.match(trial.heads[0], preview ? /Preview build exited 9/ : /build request failed/);
      await stopStands("owner").run();
    }
  }
});

test("a dirty checkout leaves the outcome of the tests unknown, and cleaning it cannot take a changed stand back", async () => {
  const uncertain = { ...existing, n: 7, m: "m7", heads: [], shows: [] };
  const pending = commit("t3.json", JSON.stringify({ scripts: scripts.map((s) => s.name === "stack-e2e"
    ? { ...s, command: 'echo run >> "$HOME/uncertain"; touch pending' } : s) }));
  const check = (head) => history.run(checkOf(uncertain, {}, { ...repaired.stored, repos: [{ ...stored.repos[0], head }] }));
  await assert.rejects(check(pending), /Expected a clean epic/);
  rmSync(join(root, "pending"));
  await assert.rejects(check(pending), /Unknown outcome of e2e-7-1.*fresh stand/);
  await assert.rejects(check(commit("later", "updated")), /revisions or selection for e2e-7-1/);
  assert.equal(readFileSync(join(dir, "uncertain"), "utf8"), "run\n");
  await stopStands("owner").run();
  assert.ok(!records.has("stands/owner/rebuilt"));
});
