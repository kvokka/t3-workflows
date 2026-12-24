// The accepted commit is on origin before the final report. Move the local
// branch at that boundary, then finish by budget or by the owner's stop.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { commands, fakeStart, fakeStep, git, records, replay } from "../support/runtime.mjs";

const tmp = process.env.HOME = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "program-end-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const root = join(tmp, "o", "shop");
const origin = root + ".git";
const url = "https://github.com/o/shop";
const issue = url + "/issues/1";
const branch = "program/abcd1234";
let accepted, worktree, pullLists, edits, pushes, runs, scanned, held = 0;
const reports = [];
const github = [];
let lost;
commands.runs.abcd1234 = { steps: [] };
commands.on = (file, args) => {
  if (file === "git" && args[0] === "push") pushes++;
  return file === "node" ? "Usage" : undefined;
};
commands.gh = (args) => {
  github.push(...args);
  switch (args.slice(0, 2).join(" ")) {
    case "api graphql":
      if (args[3].includes("pullRequests(")) {
        pullLists++;
        const nodes = [{ url: url + "/pull/3", headRefOid: accepted, headRefName: branch, baseRefName: "main",
          state: "OPEN", isDraft: true, headRepository: { id: "shop" } }];
        return [{ data: { repository: { id: "shop", url, defaultBranchRef: { name: "main" }, pullRequests: { nodes } } } }];
      }
      return { data: { resource: {
        title: "Export", body: "", viewerDidAuthor: false, url: issue,
        repository: { planningStatuses: { nodes: [{ id: "1", name: "In progress" }] } },
        comments: { nodes: [], pageInfo: { hasNextPage: false } }, subIssues: { nodes: args[3].includes("comments(last:") ? [{
          url: url + "/issues/2", state: "CLOSED", stateReason: "COMPLETED", viewerDidAuthor: true,
          body: "<!-- t3 program abcd1234 m1 -->", comments: { nodes: [{ body: reports.at(-1), viewerDidAuthor: true }] },
        }] : [] },
      } } };
    case "issue list": return [];
    case "issue view": return { parent: { url: issue }, subIssues: { nodes: Array.from({ length: held }, (_, i) => ({ url: `${url}/issues/${i + 10}` })) } };
    case "issue create": return url + "/issues/2";
    case "issue close":
      assert.equal(git(origin, "rev-parse", branch), accepted);
      git(worktree, "commit", "--allow-empty", "-qm", "unreviewed");
      return "";
    case "issue comment": reports.push(args.at(-1)); return issue;
    case "issue edit": return "";
    case "pr edit": edits++; return "";
    default: throw Error(args.join(" "));
  }
};
Object.assign(T3, {
  stop: (reason) => Effect.fail(new Error(reason)),
  subject: () => Effect.void,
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
const { default: program } = await import("../../workflows/program.mjs");
const { successorKey } = await import("../../workflows/src/program/stop.mjs");
const { inspectPair } = await import("../../workflows/src/evidence/comparison.mjs");
// Global hooks for the run that reads this config: its pre-commit refuses a file as a secret scanner would.
const hooks = mkdtempSync(join(tmp, "hooks-"));
writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\n! git grep --cached PRIVATE-token\n", { mode: 0o755 });
writeFileSync(join(tmp, "gitconfig"), `[core]\n\thooksPath = ${hooks}\n[user]\n\tname = t\n\temail = t@example.org\n`);
for (const side of ["before", "after"]) writeFileSync(join(tmp, side + ".txt"), side + " PRIVATE-token");
const input = { root, issue, goal: "Export", epic: { planReviewers: [] } };
const run = { id: "abcd1234" };
// A scenario starts on a new origin and root, with nothing counted and no hook of the scenario before it.
const setup = (command) => {
  for (const path of [root, origin, worktree]) if (path) rmSync(path, { recursive: true, force: true });
  delete process.env.GIT_CONFIG_GLOBAL;
  records.clear();
  runs = [];
  reports.length = github.length = pullLists = edits = pushes = held = 0;
  git(tmp, "init", "--bare", "-qb", "main", origin);
  git(tmp, "clone", "-q", origin, root);
  git(root, "config", "user.name", "t");
  git(root, "config", "user.email", "t@example.org");
  writeFileSync(join(root, "t3.json"), JSON.stringify({ scripts: [{ name: "ci", command }] }));
  git(root, "add", ".");
  git(root, "commit", "-qm", "start");
  return replay();
};
const endings = {
  limit: "at the limit of milestones the program ends on the accepted commit, and a comparison its hook refused is reported, not pushed",
  stop: "the owner's stop ends the program after the merge, with the architect's word and what it left the owner told with where to answer",
  handoff: "a cancel after the next run was started cancels that run alone, and a run of the chain started late stops",
  lost: "a cancel after the reply to the start of the next run was lost still cancels that run alone",
};
for (const [ending, shows] of Object.entries(endings)) test(shows, async () => {
  const history = setup("true");
  const planned = ending === "stop";
  T3.agent = history.agent(() => ({ outcome: "done", value: {
    done: false, title: "Export", task: "Export", note: planned ? "CSV comes first" : "", ...(planned && { decisions: ["Pick a currency"] }),
  } }));
  if (ending === "stop" || ending === "handoff")
    records.set("program-stops/abcd1234", { url: ending === "stop" ? issue : null, hard: false, command: 7 });
  lost = ending === "lost";
  scanned = ending === "limit";
  if (scanned) process.env.GIT_CONFIG_GLOBAL = join(tmp, "gitconfig");
  const body = program.body({ ...input, ...(planned && { thread: "owner" }), milestones: ending === "limit" ? 1 : 2 }, run);
  if (ending === "handoff") assert.equal((await history.run(body)).next, "next");
  else await assert.rejects(history.run(body), { limit: /limit of milestones/, stop: /owner stopped/, lost: /lost reply/ }[ending]);
  assert.ok(reports.at(-1).includes(url + "/pull/3"));
  // The architect's word and what it left to the owner: on the program's issue and in T3, with where to answer.
  const plan = reports.find((report) => report.startsWith("## Milestone 1 planned: Export"));
  if (!planned) assert.equal(plan, undefined);
  else {
    assert.match(plan, /💬 CSV comes first\n\n🙋 \*\*Needs you\*\*[^]*- Pick a currency\n\n📎 The milestone: \S+\/issues\/2 · the roadmap: https:\/\/github\.com\/o\/shop\/blob\/program\/abcd1234\/\S+\n\nAn answer is a comment here/);
    assert.match(records.get("notifications/owner/abcd1234/plan"), /💬 CSV comes first[^]*Pick a currency\n\nAn answer is a comment on https:\/\/github\.com\/o\/shop\/issues\/1:/);
  }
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
});

test("a program whose issue holds all the sub-issues GitHub takes plans its milestone, opens none and builds nothing", async () => {
  const full = setup("true");
  held = 100;
  T3.agent = full.agent(() => ({ outcome: "done", value: { done: false, title: "Export", task: "Export", note: "" } }));
  await assert.rejects(full.run(program.body(input, run)), /milestone 1, "Export", is planned and not built.*holds 100 already.*"base": "program\/abcd1234"/);
  assert.ok(!github.includes("create") && !full.journal.has("gh-sign-1"));
  assert.match(reports.at(-1), /ended at milestone 1/);
});

test("the last failed gate is told to the architect and named on the issue, and its log reaches no call to GitHub", async () => {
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
});

test("a failed setup leaves no branch to report: the issue names the step and keeps its output private", async () => {
  const unplaced = setup("true");
  writeFileSync(join(root, "t3.json"), JSON.stringify({ scripts: [
    { name: "ci", command: "true" }, { name: "setup", command: "echo PRIVATE-setup; exit 1", runOnWorktreeCreate: true },
  ] }));
  git(root, "commit", "-qam", "setup");
  await assert.rejects(unplaced.run(program.body(input, run)), /PRIVATE-setup/);
  assert.match(reports.at(-1), /ended at milestone 1.*Setup failed.*\[setup\].*run=abcd1234/s);
  assert.ok(!github.some((arg) => arg.includes(tmp) || arg.includes("PRIVATE-setup")));
});

test("a run started for another milestone than the one GitHub shows says so on the issue and in T3, and stops", async () => {
  const lagging = setup("true");
  const { step } = T3;
  T3.step = fakeStep((name, options, body) => name !== "resume" ? step(name, options, body) : Effect.succeed({ outcome: "done", value: {
    milestone: 1, attempt: 1, report: null, again: null, repos: {}, roadmap: "", heads: {},
  } }));
  const next = { ...input, thread: "owner", chain: run.id, program: run.id, milestone: 2 };
  await assert.rejects(lagging.run(program.body(next, { id: "late" })), /GitHub shows the program at milestone 1, and this run was started for milestone 2/);
  assert.match(reports.at(-1), /^## The program cannot go on\n\nRecovery failed\. Inspect .*<!-- t3 program abcd1234 refused late -->$/s);
  assert.match(records.get("notifications/owner/late/notify"), /cannot go on: GitHub shows the program at milestone 1/);
});
