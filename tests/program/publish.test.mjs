// Two origins, one failed push. Replay the failed step, then resume with no T3 data.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { commands, git, refused, replay } from "../support/runtime.mjs";
import { fakeGitHub } from "../support/github.mjs";
import { GATE, sandbox } from "../support/repos.mjs";

const { dir: tmp, repo: repoOf, cleanup } = sandbox("publish");
after(cleanup);
const issue = "https://github.com/o/shop/issues/1";
const ticket = "https://github.com/o/shop/issues/2";
const branch = "program/aaaa";
// GitHub: the program's issue with its history, and the milestone under it, whose closing is cut off at first.
const hub = fakeGitHub("https://github.com/o/shop");
const historyRows = hub.issue(issue).comments;
const milestone = hub.issue(ticket, { title: "Export", body: "<!-- t3 program aaaa m1 -->", viewerDidAuthor: true, parent: issue });
const comments = milestone.comments;
let cut = true;
hub.on = (args, go) => args[1] === "close" && cut ? refused("interrupted") : go();
commands.runs.resume = { run: { status: "paused", endedAt: null }, steps: [] };
T3.runs = () => Effect.succeed([]);
const history = replay();
const { settle } = await import("../../workflows/src/program/merge.mjs");
const { setupOf } = await import("../../workflows/src/program/places.mjs");
const { resumeOf } = await import("../../workflows/src/program/resume.mjs");
const { inspectPair } = await import("../../workflows/src/evidence/comparison.mjs");

const paths = {};
const origins = {};
const repos = [];
for (const repo of ["root", "api"]) {
  const map = repo === "root" && { "epic.json": '{"repos":{"root":{"path":"."},"api":{"path":"../api"}}}' };
  paths[repo] = repoOf(repo, { files: { "t3.json": GATE, ...map }, origin: true });
  origins[repo] = paths[repo] + ".git";
}
const initial = await setupOf(paths.root, branch, "main", "first", undefined, issue).run();
for (const [repo, path] of Object.entries(paths)) {
  git(path, "worktree", "remove", initial.places[repo]);
  git(path, "switch", "-qc", "epic/bbbb");
  git(path, "commit", "--allow-empty", "-qm", repo);
  repos.push({ path, repo, head: git(path, "rev-parse", "HEAD") });
  git(path, "config", "push.followTags", "true");
  git(path, "tag", "-a", "demo", "-m", "local release");
  if (repo === "api") git(path, "commit", "--allow-empty", "-qm", "unreviewed");
}
const deferred = { qa: [{ id: "download", action: "Verify UTF-8 download" }], e2e: { write: "", run: { mode: "named", names: ["legacy_csv"] } } };
const run = (rest) => history.run(settle({
  input: { root: paths.root }, id: "aaaa", run: { id: "abcd" }, issue, ticket, branch, n: 1, m: "m1",
  end: (reason) => Effect.fail(new Error(reason)),
  setup: { places: paths }, stored: { repos, rest, branch: "epic/bbbb" }, milestone: { title: "Export" },
  outcome: "not checked", passed: false, fell: true, deferred, shows: ["PRIVATE-log"],
}));
// The hooks the scenarios plant, the comparison of the second repository, and the clone a new T3 goes on in.
const pair = { base: initial.bases.api, head: repos[1].head, format: "txt", description: "Export adds headers" };
const hooks = join(paths.api, ".git", "hooks");
const interrupt = join(hooks, "post-checkout");
const pending = join(paths.api, ".git", "t3-switch");
const hook = join(origins.api, "hooks", "pre-receive");
const fresh = join(tmp, "new", "o", "root");
const resume = (id = "resume") => resumeOf("aaaa", branch, fresh, undefined, issue, [], id).run();
let later;

test("setup records the starting commits once on the program's issue", () => {
  assert.equal(historyRows.length, 1);
});

test("a closing record too long for GitHub stops the merge before a branch moves or a comment is written", async () => {
  await assert.rejects(run("я".repeat(30_000)), /closing record.*exceeds/);
  history.journal.clear();
  commands.sealed = 40_000;
  await assert.rejects(run(), /closing record.*exceeds/);
  commands.sealed = undefined;
  for (const [repo, path] of Object.entries(paths)) {
    assert.equal(git(path, "rev-parse", branch), initial.bases[repo]);
    assert.equal(git(origins[repo], "branch", "--list", branch), "");
  }
  assert.equal(comments.length, 0);
});

test("a last repository that left its reviewed commit blocks even the first fast-forward", async () => {
  history.journal.clear();
  await assert.rejects(run(), /api: expected epic.*found/);
  assert.equal(git(paths.root, "rev-parse", branch), initial.bases.root);
  git(paths.api, "switch", "-qc", "unreviewed");
  git(paths.api, "branch", "-f", "epic/bbbb", repos[1].head);
  git(paths.api, "switch", "-q", "epic/bbbb");
});

test("a hook that leaves an edit at the switch stops the merge after the first fast-forward", async () => {
  // One closing record carries both public comparison links and private checks across retries.
  writeFileSync(join(tmp, "before.txt"), "1");
  writeFileSync(join(tmp, "after.txt"), "id\n1");
  repos[1].comparison = await inspectPair(tmp, pair, pair.base, pair.head).run();
  git(paths.api, "config", "core.hooksPath", hooks);
  writeFileSync(interrupt, "#!/bin/sh\ntouch dirty\n", { mode: 0o755 });
  await assert.rejects(run(), /1 uncommitted paths/);
  assert.equal(git(paths.root, "rev-parse", branch), repos[0].head);
  assert.equal(git(paths.api, "branch", "--show-current"), branch);
  assert.equal(git(paths.api, "rev-parse", branch), initial.bases.api);
  rmSync(interrupt);
  rmSync(join(paths.api, "dirty"));
});

test("an edit left by a fast-forward that went through stops the publication: nothing is pushed before the trees are clean", async () => {
  const after = join(hooks, "post-merge");
  writeFileSync(after, "#!/bin/sh\ntouch dirty\n", { mode: 0o755 });
  await assert.rejects(run(), /1 uncommitted paths/);
  assert.equal(git(paths.api, "rev-parse", branch), repos[1].head);
  assert.equal(git(origins.root, "branch", "--list", branch), "");
  rmSync(after);
  rmSync(join(paths.api, "dirty"));
});

test("a switch between branches at one commit needs its checkout hook to pass, at each retry", async () => {
  git(paths.api, "switch", "-q", "epic/bbbb");
  writeFileSync(interrupt, "#!/bin/sh\necho called >>.git/calls\nexit 9\n", { mode: 0o755 });
  for (let i = 1; i <= 2; i++) {
    await assert.rejects(run(), /git switch .* exited/);
    assert.equal(git(paths.api, "branch", "--show-current"), branch);
    assert.equal(readFileSync(join(paths.api, ".git", "calls"), "utf8"), "called\n".repeat(i));
    assert.ok(existsSync(pending));
    assert.equal(git(origins.root, "branch", "--list", branch), "");
    assert.equal(milestone.state, "OPEN");
  }
  rmSync(interrupt);
});

test("a push the last origin refuses leaves the first one published, with no tag, no closing record and the milestone open", async () => {
  git(origins.api, "config", "core.hooksPath", join(origins.api, "hooks"));
  writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await assert.rejects(run(), /pre-receive hook declined/);
  assert.ok(!existsSync(pending));
  assert.equal(git(origins.root, "rev-parse", branch), repos[0].head);
  assert.equal(git(paths.api, "rev-parse", branch), repos[1].head);
  assert.equal(git(origins.root, "tag"), "");
  assert.equal(comments.length, 0);
  assert.equal(milestone.state, "OPEN");
});

test("a new T3 finds that open milestone from GitHub and the origins alone, and a commit made during the recovery stops it", async () => {
  process.env.HOME = join(tmp, "new");
  mkdirSync(join(tmp, "data"));
  process.env.T3CODE_HOME = join(tmp, "link");
  symlinkSync(join(tmp, "data"), process.env.T3CODE_HOME);
  for (const repo of ["root", "api"]) git(tmp, "clone", "-q", "--single-branch", origins[repo], join(tmp, "new", "o", repo));
  const open = await resume();
  assert.equal(open.milestone, 1);
  const setup = () => setupOf(fresh, branch, undefined, "resume", open, issue).run();
  const { places } = await setup();
  git(places.api, "commit", "-qm", "another commit", "--allow-empty");
  await assert.rejects(setup(), /api changed during recovery/);
  git(places.api, "switch", "-qc", "other");
  git(places.api, "branch", "-f", branch, open.heads.api);
  git(places.api, "switch", branch);
  rmSync(hook);
});

test("the replay keeps a later commit of the first origin, closes the milestone only with every head on its origin, and writes one closing record with nothing private in it", async () => {
  git(paths.root, "commit", "--allow-empty", "-qm", "owner");
  git(paths.root, "push", "origin", branch);
  later = git(paths.root, "rev-parse", branch);
  await assert.rejects(run(), /interrupted/);
  assert.equal(comments.length, 1);
  assert.equal(git(origins.api, "rev-parse", branch), repos[1].head);
  assert.equal(git(origins.root, "rev-parse", branch), later);
  cut = false;
  git(origins.api, "update-ref", "-d", `refs/heads/${branch}`);
  await assert.rejects(run(), /api: .* must be reachable/);
  assert.equal(milestone.state, "OPEN");
  git(paths.api, "push", "origin", branch);
  const settled = await run();
  assert.equal(settled.choice, "merge");
  assert.equal(comments.length, 1);
  const closing = comments[0].body;
  const proof = Buffer.from(closing.trimEnd().split(" ").at(-2), "base64").toString();
  assert.doesNotMatch(closing + proof, /PRIVATE-log|UTF-8 download|legacy_csv/);
  assert.equal(JSON.parse(proof).sealed, history.journal.get("seal-checks"));
  assert.deepEqual(JSON.parse(proof).heads[1].pair, { ...pair, sha: git(origins.api, "rev-parse", "shots/program/aaaa/abcd") });
  assert.ok(!proof.includes(tmp));
});

test("after that closing a resume belongs to one run and goes on with what was deferred: at the next milestone, or at the next attempt GitHub knows of", async () => {
  await assert.rejects(resume("competitor"), /belongs to run resume/);
  assert.equal(git(fresh, "rev-parse", branch), repos[0].head);
  const next = await resume();
  assert.equal(next.milestone, 2);
  assert.deepEqual(next.deferred, deferred);
  const second = hub.issue(ticket + "0", { ...milestone, url: ticket + "0", state: "OPEN", body: "<!-- t3 program aaaa m2 -->", comments: [] });
  const replanned = await resume();
  assert.equal(replanned.attempt, 2);
  assert.deepEqual(replanned.deferred, deferred);
  // Planned again a second time: the attempt before left its word on the milestone's issue, and a branch each.
  second.comments.push({ viewerDidAuthor: true, body: "<!-- t3 program aaaa m2.2 again -->" });
  const third = await resume();
  assert.deepEqual([third.attempt, third.builds.map((r) => r.key)], [3, ["aaaa/m2.2", "aaaa/m2"]]);
  second.comments.pop();
  Object.assign(second, { state: "CLOSED", stateReason: "NOT_PLANNED" });
  const afterDrop = await resume();
  assert.equal(afterDrop.milestone, 3);
  assert.deepEqual(afterDrop.deferred, deferred);
  hub.issues.delete(second.url);
});

test("the starting commits come from the one record on the issue, whatever base is given, and never from an edited record", async () => {
  git(fresh, "switch", "-qc", "inspect", branch);
  git(fresh, "branch", "-f", "main", branch);
  for (const base of [undefined, "main"])
    assert.deepEqual((await setupOf(fresh, branch, base, "resume", undefined, issue).run()).bases, initial.bases);
  assert.equal(historyRows.length, 1);
  historyRows[0].lastEditedAt = "now";
  await assert.rejects(setupOf(fresh, branch, "main", "resume", undefined, issue).run(), /Missing starting commit/);
  delete historyRows[0].lastEditedAt;
  assert.equal(git(fresh, "rev-parse", branch), later);
  assert.equal(git(join(fresh, "../api"), "rev-parse", branch), repos[1].head);
});

test("a local ref is no proof: an origin branch that is gone, behind or diverged blocks the recovery", async () => {
  git(origins.api, "update-ref", "-d", `refs/heads/${branch}`);
  await assert.rejects(resume(), /api: .* must be reachable/);
  git(paths.api, "push", "origin", `main:refs/heads/${branch}`);
  await assert.rejects(resume(), /api: .* must be reachable/);
  git(paths.api, "switch", "main");
  git(paths.api, "commit", "--allow-empty", "-qm", "other");
  git(paths.api, "push", "origin", `main:refs/heads/${branch}`);
  await assert.rejects(resume(), /diverged/);
  assert.equal(git(join(fresh, "../api"), "rev-parse", branch), repos[1].head);
});
