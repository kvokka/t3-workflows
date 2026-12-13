// The bootstrap CLI checks working files. An epic and a program read the same map at a commit.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import "./test-runtime.mjs";
import { configOf } from "./epic-repos.mjs";
import { setupOf } from "./program-places.mjs";

const tmp = mkdtempSync(join(tmpdir(), "bootstrap-"));
process.env.HOME = tmp;
const root = join(tmp, "o/root");
const worker = join(tmp, "o/worker");
const feature = join(tmp, "o/worktrees/root/feature");
const other = join(tmp, "o/worktrees/root/worker");
const member = join(tmp, "o/worktrees/worker/feature");
const cli = fileURLToPath(new URL("./project.mjs", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const commit = (cwd) => {
  git(cwd, "add", ".");
  git(cwd, "-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "project");
  return git(cwd, "rev-parse", "HEAD");
};
const write = (cwd, file, data) => writeFileSync(join(cwd, file), JSON.stringify(data));
const gate = { scripts: [{ name: "ci", command: "exit 1" }] };
const repos = { root: { path: "." }, worker: { path: "../worker" } };
const check = (args = [], input, cwd = feature) =>
  spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", input: JSON.stringify(input) });
const ok = (result) => {
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const fails = (result, message) => {
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, message);
};

try {
  for (const cwd of [root, worker, other]) {
    mkdirSync(cwd, { recursive: true });
    git(cwd, "init", "-qb", "main");
    write(cwd, "t3.json", gate);
    commit(cwd);
  }
  ok(check([], undefined, root)); // a single project
  git(root, "worktree", "add", "-qb", "feature", feature);
  git(worker, "worktree", "add", "-qb", "feature", member);
  const coder = { instanceId: "local", model: "example", options: [{ id: "enabled", value: false }] };
  write(feature, "epic.json", { repos: { ...repos, root: { path: ".", coder } } });
  const rootSha = commit(feature);
  write(other, "t3.json", {});
  write(root, "t3.json", {});
  const output = ok(check());
  for (const value of [root, feature, rootSha, worker, git(worker, "rev-parse", "HEAD")]) assert.ok(output.includes(value));
  assert.ok(!output.includes(other));
  assert.doesNotMatch(output, /local changes/);

  write(worker, "t3.json", {});
  fails(check(), /worker\/t3.json has no script named ci/);
  write(member, "t3.json", { scripts: [{ name: "ci", command: "updated" }] });
  const sha = commit(member);
  const args = ["--worktree", `worker=${member}`];
  const updated = ok(check(args));
  assert.ok(updated.includes(member) && updated.includes(sha));
  fails(check(["--worktree", `worker=${other}`]), /not a worktree/);
  fails(check([...args, ...args]), /distinct member/);
  fails(check(["--worktree", `wrong=${member}`]), /distinct member/);
  write(member, "t3.json", {});
  fails(check(args), /feature\/t3.json has no script named ci/);
  write(member, "t3.json", gate);
  assert.match(ok(check(args)), /local changes/);

  const launch = [...args, "--base", "feature"];
  fails(check(launch), /differ.*worker\/t3.json/);
  git(member, "restore", "t3.json");
  const selected = ok(check([...launch, "--t3"], [{ workspaceRoot: root }, { workspaceRoot: worker }]));
  assert.match(selected, /registered in T3/);
  assert.match(selected, /Program route at feature: epic/);
  for (const revision of [rootSha, sha]) assert.ok(selected.includes(`starts at ${revision}`));
  const mismatch = check(["--base", "HEAD"]);
  fails(mismatch, /differ.*epic.json/);
  assert.match(mismatch.stdout, /HEAD: review-loop/);
  const topics = "engineering/system/rules";
  mkdirSync(join(feature, topics), { recursive: true });
  const system = [...launch, "--system"];
  fails(check(system), /rules\.md/);
  const shared = join(feature, "engineering/system/rules.md");
  const overview = join(feature, "engineering/system/overview.md");
  writeFileSync(join(root, ".git/info/exclude"), "engineering/system/*.md\n");
  writeFileSync(shared, "policy");
  writeFileSync(overview, "map");
  fails(check(launch), /differ.*rules\.md.*overview\.md/);
  writeFileSync(join(root, ".git/info/exclude"), "");
  commit(feature);
  ok(check(system));
  writeFileSync(overview, "other");
  fails(check(system), /differ.*overview\.md/);
  rmSync(overview);
  symlinkSync("rules.md", overview);
  fails(check(launch), /overview\.md.*regular file/);
  commit(feature);
  rmSync(overview);
  writeFileSync(overview, "policy");
  fails(check(launch), /overview\.md.*regular file/);
  commit(feature);
  ok(check(system));
  writeFileSync(join(feature, topics, "gate.md"), "Invalid header");
  commit(feature);
  writeFileSync(join(feature, topics, "gate.md"), "When: CI");
  fails(check(launch), /gate.md has no line/);
  commit(feature);
  ok(check(launch));
  git(feature, "config", "status.showUntrackedFiles", "no");
  writeFileSync(join(feature, "note"), "draft");
  assert.match(ok(check(launch)), /local changes/);
  git(root, "restore", "t3.json");
  writeFileSync(join(root, ".git/info/exclude"), "epic.json\n");
  write(root, "epic.json", { repos: { root: repos.root } });
  ok(check([], undefined, root));
  fails(check(["--base", "HEAD"], undefined, root), /differ.*epic.json/);
  writeFileSync(join(root, ".git/info/exclude"), "");
  write(member, "t3.json", gate);

  const only = join(tmp, "o", "one");
  git(tmp, "init", "-qb", "main", only);
  writeFileSync(join(only, ".gitignore"), "t3.json\n");
  write(only, "t3.json", gate);
  commit(only);
  ok(check([], undefined, only));
  fails(check(["--base", "HEAD"], undefined, only), /t3.json/);

  const registered = [...args, "--t3"];
  const project = (workspaceRoot) => ({ workspaceRoot });
  assert.match(ok(check(registered, [project(root), project(worker)])), /registered in T3/);
  fails(check(registered, [project(feature), project(member)]), /No active T3 project at .*root, .*worker/);
  for (const field of ["archivedAt", "deletedAt"])
    fails(check(registered, [project(root), { ...project(worker), [field]: "today" }]), /No active T3 project at .*worker/);

  for (const [field, value] of [
    ["roadmap", 2], ["about", 23], ["about", null], ["coder", "x"], ["coder", false], ["coder", {}],
    ["coder", { ...coder, options: {} }], ["coder", { ...coder, options: [{ id: "enabled", value: 1 }] }],
  ]) {
    write(root, "epic.json", field === "roadmap" ? { repos, roadmap: value } : { repos: { ...repos, worker: { ...repos.worker, [field]: value } } });
    commit(root);
    const message = new RegExp(field);
    fails(check([], undefined, root), message);
    await assert.rejects(configOf(root).run(), message);
    await assert.rejects(setupOf(root, "program/invalid", undefined, "invalid").run(), message);
    assert.equal(git(root, "branch", "--list", "program/invalid"), "");
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
