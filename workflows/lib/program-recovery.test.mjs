// Interrupt before dispatch, or reject a map before the first worktree is switched.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeStep, git, records } from "./test-runtime.mjs";

const { buildOf } = await import("./program-build.mjs");
const { setupOf } = await import("./program-places.mjs");
const { settle } = await import("./program-merge.mjs");
const { resumeOf } = await import("./program-resume.mjs");
const { default: program } = await import("../program.mjs");
const dir = process.env.HOME = mkdtempSync(join(tmpdir(), "milestone-"));
const repo = (name) => {
  const path = join(dir, "o", name);
  mkdirSync(path, { recursive: true });
  git(path, "init", "-qb", "main");
  git(path, "config", "user.name", "Test");
  git(path, "config", "user.email", "test@example.org");
  writeFileSync(join(path, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
  git(path, "add", ".");
  git(path, "commit", "-qm", "initial");
  return path;
};
T3.runs = () => Effect.succeed([]);
try {
  const root = repo("store");
  const branch = "program/local";
  const setup = await setupOf(root, branch, "main", "parent").run();
  const { worktree } = setup;
  const input = { root, program: "local" };
  const run = buildOf({ input, setup, branch, run: { id: "parent" }, id: "local", m: "m1", n: 1,
    milestone: { title: "Buy", task: "Buy" }, prompts: { task: "{{task}}" } });
  T3.step = fakeStep((name, _, body) => name === "loop-1/start" ? Effect.fail(new Error("cancelled")) : body);
  await assert.rejects(run("").run(), /cancelled/);
  assert.equal(git(worktree, "branch", "--show-current"), "milestone/local-m1");
  assert.ok(!records.has("children/review-loop/local/m1"));
  // Reclaim the checkout with T3's cleanup receipt and the saved branch intent.
  writeFileSync(join(dir, "t3"), `#!/bin/sh
test "$*" = "workflow show parent --json" || exit 1
echo '{"run":{"status":"cancelled","endedAt":"now"},"steps":[{"name":"onEnd","status":"completed"}]}'`, { mode: 0o755 });
  process.env.PATH = dir + ":" + process.env.PATH;
  await program.onEnd(input, { id: "parent", outcome: "cancelled" }).run();
  const resume = await resumeOf("local", branch, root, "main", null, [], "next").run();
  assert.deepEqual([resume.milestone, resume.attempt], [1, 2]);
  const recover = () => setupOf(root, branch, "main", "next", resume).run();
  git(worktree, "switch", "-qc", "milestone/local-m1-2");
  writeFileSync(join(worktree, "pending"), "uncommitted");
  await assert.rejects(recover(), /Unexpected branch/);
  assert.ok(existsSync(join(worktree, "pending")));
  git(worktree, "switch", "-q", "milestone/local-m1");
  assert.match((await recover()).left, /stash/);
  assert.equal(git(worktree, "branch", "--show-current"), branch);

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
  const setup2 = await setupOf(main, "program/multi", "main", "owner").run();
  const places = setup2.places;
  for (const path of Object.values(places)) git(path, "switch", "-qc", "epic/build");
  const build = (members) => {
    const head = map(places.root, members);
    const repos = [{ repo: "api", path: setup2.repos.api, head: git(places.api, "rev-parse", "HEAD") }, { repo: "root", path: main, head }];
    return settle({ input: { root: main }, setup: setup2, id: "multi", n: 1, m: "m1", branch: "program/multi",
      run: { id: "owner" }, issue: null, ticket: null, milestone: { title: "Ship" }, stored: { branch: "epic/build", repos },
      passed: true, fell: false, outcome: "passed", round: 0, shows: [], heads: [] }).run();
  };
  for (const change of [{}, { service: api }]) {
    await assert.rejects(build(change), /Restore api in epic.json/);
    for (const path of Object.values(places)) assert.equal(git(path, "branch", "--show-current"), "epic/build");
  }
  await assert.rejects(build({ api: { path: "../web" } }), /Restore the path for api/);
  assert.equal((await build({ api, web: { path: "../web" } })).choice, "merge");
  map(places.root, { web: { path: "../web" } });
  await assert.rejects(resumeOf("multi", "program/multi", main, "main", null, [], "later").run(), /Restore api/);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
