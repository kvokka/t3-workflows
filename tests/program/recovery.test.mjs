// Interrupt before dispatch, or reject a map before the first worktree is switched.
import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { commands, fakeStep, git, records } from "../support/runtime.mjs";
import { fakeGitHub } from "../support/github.mjs";
import { GATE, sandbox } from "../support/repos.mjs";

// GitHub: the issue of the programs here, the open milestone of the first under it, and what they write on each.
const issue = "https://github.com/o/store/issues/1", ticket = issue + "2";
fakeGitHub("https://github.com/o/store").issue(ticket, { title: "Buy", body: "<!-- t3 program local m1 -->", viewerDidAuthor: true, parent: issue });
const { begunBy } = await import("../../workflows/src/commands/resume.mjs");
const { buildOf } = await import("../../workflows/src/program/build.mjs");
const { setupOf } = await import("../../workflows/src/program/places.mjs");
const { settle } = await import("../../workflows/src/program/merge.mjs");
const { resumeOf } = await import("../../workflows/src/program/resume.mjs");
const { default: program } = await import("../../workflows/program.mjs");
const { dir, repo: plain, cleanup } = sandbox("milestone");
after(cleanup);
const repo = (name) => plain(name, { files: { "t3.json": GATE }, origin: true });
T3.runs = () => Effect.succeed([]);
const root = repo("store");
const branch = "program/local";
const setup = await setupOf(root, branch, "main", "parent", undefined, issue).run();
const { worktree } = setup;
const input = { root, program: "local" };
const run = buildOf({ input, setup, branch, run: { id: "parent" }, id: "local", m: "m1", n: 1, issue, ticket,
  milestone: { title: "Buy", task: "Buy", heads: setup.planning }, prompts: { task: "{{task}}" } });
// The build is cancelled as its loop starts.
T3.step = fakeStep((name, _, body) => name === "loop-1/start" ? Effect.fail(new Error("cancelled")) : body);
const main = repo("product");
repo("api");
repo("web");
const map = (path, members) => {
  const repos = { root: { path: "." }, ...members };
  writeFileSync(join(path, "epic.json"), JSON.stringify({ repos }));
  git(path, "add", "epic.json");
  git(path, "commit", "-qm", "map");
  return git(path, "rev-parse", "HEAD");
};
const api = { path: "../api" };
map(main, { api });

test("a build cancelled as its loop starts stays on its milestone's branch and records no child", async () => {
  await assert.rejects(run("").run(), /cancelled/);
  assert.equal(git(worktree, "branch", "--show-current"), "milestone/local-m1");
  assert.ok(!records.has("children/review-loop/local/m1"));
});

test("that build, started again, takes in a new plan only at the planned root and never on a branch a hook switched to", async () => {
  const previous = git(worktree, "rev-parse", "HEAD");
  git(worktree, "branch", "personal-work");
  git(worktree, "switch", "-q", branch);
  git(worktree, "commit", "--allow-empty", "-qm", "new plan");
  await assert.rejects(run("").run(), /Expected program\/local at the planned root/);
  setup.planning.root = git(worktree, "rev-parse", "HEAD");
  git(worktree, "config", "core.hooksPath", dir);
  const hook = join(dir, "post-checkout");
  writeFileSync(hook, "#!/bin/sh\ngit symbolic-ref HEAD refs/heads/personal-work\n", { mode: 0o755 });
  await assert.rejects(run("").run(), /Expected a clean milestone.*personal-work/);
  assert.equal(git(worktree, "rev-parse", "personal-work"), previous);
  rmSync(hook);
  git(worktree, "switch", "-q", "milestone/local-m1");
});

test("after the cancel, the next run takes that checkout back from the milestone's branch alone and stashes what was uncommitted", async () => {
  // Reclaim the checkout with T3's cleanup receipt and the saved branch intent.
  commands.runs.parent = { run: { status: "cancelled", endedAt: "now" }, steps: [{ name: "onEnd", status: "completed" }] };
  await program.onEnd(input, { id: "parent", outcome: "cancelled" }).run();
  const resume = await resumeOf("local", branch, root, "main", issue, [], "next").run();
  assert.deepEqual([resume.milestone, resume.attempt], [1, 2]);
  const recover = () => setupOf(root, branch, "main", "next", resume, issue).run();
  git(worktree, "switch", "-qc", "milestone/local-m1-2");
  writeFileSync(join(worktree, "pending"), "uncommitted");
  await assert.rejects(recover(), /Unexpected branch/);
  assert.ok(existsSync(join(worktree, "pending")));
  git(worktree, "switch", "-q", "milestone/local-m1");
  assert.match((await recover()).left.repos.root, /stash/);
  assert.equal(git(worktree, "branch", "--show-current"), branch);
});

test("a checkout that is away keeps the only copy of its staged edit through the recovery of a program and of a command", async () => {
  const neighbour = join(dir, "o", "neighbour");
  git(main, "worktree", "add", "-qb", "personal", neighbour);
  const index = join(git(neighbour, "rev-parse", "--absolute-git-dir"), "index");
  writeFileSync(join(neighbour, "draft"), "staged");
  git(neighbour, "add", "draft");
  writeFileSync(join(neighbour, "draft"), "working");
  const staged = readFileSync(index);
  renameSync(neighbour, neighbour + ".away");
  await resumeOf("multi", "program/multi", main, "main", issue, [], "owner").run();
  assert.deepEqual(readFileSync(index), staged);
  await begunBy(main, ["abc"], "owner").run();
  assert.deepEqual(readFileSync(index), staged);
  renameSync(neighbour + ".away", neighbour);
  assert.equal(git(neighbour, "show", ":draft"), "staged");
  assert.equal(readFileSync(join(neighbour, "draft"), "utf8"), "working");
});

test("a map that drops or moves a member is refused before a worktree is switched, and one that adds a member goes on", async () => {
  const setup2 = await setupOf(main, "program/multi", "main", "owner", undefined, issue).run();
  const places = setup2.places;
  for (const path of Object.values(places)) git(path, "switch", "-qc", "epic/build");
  const build = (members) => {
    const head = map(places.root, members);
    const repos = [{ repo: "api", path: setup2.repos.api, head: git(places.api, "rev-parse", "HEAD") }, { repo: "root", path: main, head }];
    return settle({ input: { root: main }, setup: setup2, id: "multi", n: 1, m: "m1", branch: "program/multi",
      run: { id: "owner" }, issue, ticket, milestone: { title: "Ship" }, stored: { branch: "epic/build", repos },
      passed: true, fell: false, outcome: "passed", round: 0, shows: [], heads: [] }).run();
  };
  for (const change of [{}, { service: api }]) {
    await assert.rejects(build(change), /Restore api in epic.json/);
    for (const path of Object.values(places)) assert.equal(git(path, "branch", "--show-current"), "epic/build");
  }
  await assert.rejects(build({ api: { path: "../web" } }), /Restore the path for api/);
  assert.equal((await build({ api, web: { path: "../web" } })).choice, "merge");
  const other = join(dir, "o", "other");
  git(main, "clone", "-q", "-b", "main", setup2.repos.api, other);
  map(places.root, { api: { path: "../other" } });
  await assert.rejects(resumeOf("multi", "program/multi", main, "main", issue, [], "owner").run(), /Restore the path for api/);
  await assert.rejects(setupOf(main, "program/multi", "main", "owner", undefined, issue).run(), /Restore the path for api/);
  assert.equal(git(other, "branch", "--list", "program/multi"), "");
  map(places.root, { api: { path: "../api/." }, web: { path: "../web" } });
  const expanded = await resumeOf("multi", "program/multi", main, "main", issue, [], "owner").run();
  const next = await setupOf(main, "program/multi", "main", "owner", expanded, issue).run();
  assert.equal(next.bases.web, git(next.repos.web, "rev-parse", "main"));
  map(places.root, { web: { path: "../web" } });
  await assert.rejects(resumeOf("multi", "program/multi", main, "main", issue, [], "later").run(), /Restore api/);
});
