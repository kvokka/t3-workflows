// Two origins, one failed push. Replay the failed step, then resume with no T3 data.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { git, projectCommand, replay } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "publish-"));
process.env.HOME = tmp;
const { execFile } = childProcess;
const issue = "https://github.com/o/shop/issues/1";
const ticket = "https://github.com/o/shop/issues/2";
const branch = "program/aaaa";
const milestone = { url: ticket, title: "Export", body: "<!-- t3 program aaaa m1 -->", viewerDidAuthor: true, state: "OPEN" };
const comments = [], historyRows = [];
let cut = true;
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (projectCommand(file, args)) return execFile(file, args, options, done);
  if (file === "t3" && args[2] === "resume")
    return done(null, JSON.stringify({ run: { status: "paused", endedAt: null }, steps: [] }), "");
  assert.equal(file, "gh");
  if (args[0] === "api") {
    const resource = args.join(" ").includes("comments(first:")
      ? { comments: { nodes: args.includes(`url=${ticket}`) ? comments : historyRows, pageInfo: { hasNextPage: false } } }
      : { subIssues: { nodes: [milestone] } };
    return done(null, JSON.stringify({ data: { resource } }), "");
  }
  if (args[2] === issue && args[1] === "comment") {
    historyRows.push({ viewerDidAuthor: true, body: args.at(-1) });
    return done(null, "saved", "");
  }
  assert.equal(args[2], ticket);
  if (args[1] === "comment") comments.push({ body: args.at(-1), url: "comment", viewerDidAuthor: true });
  else {
    assert.equal(args[1], "close");
    if (cut) return done({ code: 1 }, "", "interrupted");
    Object.assign(milestone, { state: "CLOSED", stateReason: "COMPLETED" });
  }
  done(null, "comment", "");
});
syncBuiltinESMExports();
T3.runs = () => Effect.succeed([]);
const history = replay();
const { settle } = await import("./program-merge.mjs");
const { setupOf } = await import("./program-places.mjs");
const { resumeOf } = await import("./program-resume.mjs");

try {
  const paths = {};
  const origins = {};
  const repos = [];
  for (const repo of ["root", "api"]) {
    const origin = origins[repo] = join(tmp, "o", repo + ".git");
    const path = paths[repo] = join(tmp, "o", repo);
    git(tmp, "init", "--bare", "-qb", "main", origin);
    git(tmp, "clone", "-q", origin, path);
    writeFileSync(join(path, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
    if (repo === "root") writeFileSync(join(path, "epic.json"), '{"repos":{"root":{"path":"."},"api":{"path":"../api"}}}');
    git(path, "add", ".");
    git(path, "commit", "-qm", "base");
    git(path, "push", "-q", "origin", "main");
  }
  const initial = await setupOf(paths.root, branch, "main", "first", undefined, issue).run();
  assert.equal(historyRows.length, 1);
  for (const [repo, path] of Object.entries(paths)) {
    git(path, "worktree", "remove", initial.places[repo]);
    git(path, "switch", "-qc", "epic/bbbb");
    git(path, "commit", "--allow-empty", "-qm", repo);
    repos.push({ path, repo, head: git(path, "rev-parse", "HEAD") });
    git(path, "config", "push.followTags", "true");
    git(path, "tag", "-a", "demo", "-m", "local release");
    if (repo === "api") git(path, "commit", "--allow-empty", "-qm", "unreviewed");
  }
  const run = (rest) => history.run(settle({
    input: { root: paths.root }, id: "aaaa", run: { id: "abcd" }, issue, ticket, branch, n: 1, m: "m1",
    end: (reason) => Effect.fail(new Error(reason)),
    setup: { places: paths }, stored: { repos, rest, branch: "epic/bbbb" }, milestone: { title: "Export" }, outcome: "passed", passed: true, fell: false, shows: [],
  }));
  await assert.rejects(run("я".repeat(30_000)), /closing record.*exceeds/);
  for (const [repo, path] of Object.entries(paths)) {
    assert.equal(git(path, "rev-parse", branch), initial.bases[repo]);
    assert.equal(git(origins[repo], "branch", "--list", branch), "");
  }
  assert.equal(comments.length, 0);
  history.journal.clear();
  // A stale last repository blocks even the first fast-forward.
  await assert.rejects(run(), /api: expected epic.*found/);
  assert.equal(git(paths.root, "rev-parse", branch), initial.bases.root);
  git(paths.api, "switch", "-qc", "unreviewed");
  git(paths.api, "branch", "-f", "epic/bbbb", repos[1].head);
  git(paths.api, "switch", "-q", "epic/bbbb");
  // Interrupt the merge after one fast-forward and the next switch.
  const hooks = join(paths.api, ".git", "hooks");
  git(paths.api, "config", "core.hooksPath", hooks);
  const interrupt = join(hooks, "post-checkout");
  writeFileSync(interrupt, "#!/bin/sh\ntouch dirty\n", { mode: 0o755 });
  await assert.rejects(run(), /1 uncommitted paths/);
  assert.equal(git(paths.root, "rev-parse", branch), repos[0].head);
  assert.equal(git(paths.api, "branch", "--show-current"), branch);
  assert.equal(git(paths.api, "rev-parse", branch), initial.bases.api);
  rmSync(interrupt);
  rmSync(join(paths.api, "dirty"));
  // A successful fast-forward can also leave edits. Publication waits for clean trees.
  const after = join(hooks, "post-merge");
  writeFileSync(after, "#!/bin/sh\ntouch dirty\n", { mode: 0o755 });
  await assert.rejects(run(), /1 uncommitted paths/);
  assert.equal(git(paths.api, "rev-parse", branch), repos[1].head);
  assert.equal(git(origins.root, "branch", "--list", branch), "");
  rmSync(after);
  rmSync(join(paths.api, "dirty"));
  const hook = join(origins.api, "hooks", "pre-receive");
  git(origins.api, "config", "core.hooksPath", join(origins.api, "hooks"));
  writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await assert.rejects(run(), /pre-receive hook declined/);
  assert.equal(git(origins.root, "rev-parse", branch), repos[0].head);
  assert.equal(git(paths.api, "rev-parse", branch), repos[1].head);
  assert.equal(git(origins.root, "tag"), "");
  assert.equal(comments.length, 0);
  assert.equal(milestone.state, "OPEN");

  process.env.HOME = join(tmp, "new");
  mkdirSync(join(tmp, "data"));
  process.env.T3CODE_HOME = join(tmp, "link");
  symlinkSync(join(tmp, "data"), process.env.T3CODE_HOME);
  const fresh = join(tmp, "new", "o", "root");
  for (const repo of ["root", "api"]) git(tmp, "clone", "-q", "--single-branch", origins[repo], join(tmp, "new", "o", repo));
  const resume = (id = "resume") => resumeOf("aaaa", branch, fresh, undefined, issue, [], id).run();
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
  // A later commit in the first origin must survive replay.
  git(paths.root, "commit", "--allow-empty", "-qm", "owner");
  git(paths.root, "push", "origin", branch);
  const later = git(paths.root, "rev-parse", branch);
  await assert.rejects(run(), /interrupted/);
  assert.equal(comments.length, 1);
  assert.equal(git(origins.api, "rev-parse", branch), repos[1].head);
  assert.equal(git(origins.root, "rev-parse", branch), later);
  cut = false;
  git(origins.api, "update-ref", "-d", `refs/heads/${branch}`);
  await assert.rejects(run(), /api: .* must be reachable/);
  assert.equal(milestone.state, "OPEN");
  git(paths.api, "push", "origin", branch);
  assert.equal((await run()).choice, "merge");
  assert.equal(comments.length, 1);
  await assert.rejects(resume("competitor"), /belongs to run resume/);
  assert.equal(git(fresh, "rev-parse", branch), repos[0].head);
  assert.equal((await resume()).milestone, 2);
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

  // A local ref is no proof. A missing origin branch or a divergent history blocks recovery.
  git(origins.api, "update-ref", "-d", `refs/heads/${branch}`);
  await assert.rejects(resume(), /api: .* must be reachable/);
  git(paths.api, "push", "origin", `main:refs/heads/${branch}`);
  await assert.rejects(resume(), /api: .* must be reachable/);
  git(paths.api, "switch", "main");
  git(paths.api, "commit", "--allow-empty", "-qm", "other");
  git(paths.api, "push", "origin", `main:refs/heads/${branch}`);
  await assert.rejects(resume(), /diverged/);
  assert.equal(git(join(fresh, "../api"), "rev-parse", branch), repos[1].head);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
