// The bootstrap CLI checks working files. An epic and a program read the same map at a commit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { git } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";
import { changedChecks, gateIn } from "../../workflows/src/project/map.mjs";
import { configOf } from "../../workflows/src/runs/worktrees.mjs";
import { rulesOf, rulesText } from "../../workflows/src/epic/rules.mjs";
import { basePair } from "../../workflows/src/program/bases.mjs";
import { setupOf } from "../../workflows/src/program/places.mjs";
import { resumeOf } from "../../workflows/src/program/resume.mjs";

const { dir: tmp, repo, cleanup } = sandbox("bootstrap");
after(cleanup);
process.env.PATH = `${tmp}:${process.env.PATH}`;
const issue = "https://github.com/o/root/issues/1";
const said = join(tmp, "said");
const root = join(tmp, "o/root");
const worker = join(tmp, "o/worker");
const feature = join(tmp, "o/worktrees/root/feature");
const other = join(tmp, "o/worktrees/root/worker");
const member = join(tmp, "o/worktrees/worker/feature");
const cli = fileURLToPath(new URL("../../workflows/bin/check-project.mjs", import.meta.url));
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

// GitHub keeps the comments on the program's issue: the starting commits of its branches.
writeFileSync(said, "");
writeFileSync(join(tmp, "gh"), `#!/bin/sh
if test "$1 $2" = "issue comment"; then jq -n --arg body "$5" '{body: $body, viewerDidAuthor: true}' >> "$HOME/said"
else jq -s '{data: {resource: {comments: {nodes: ., pageInfo: {hasNextPage: false}}}}}' "$HOME/said"
fi`, { mode: 0o755 });
for (const name of ["root", "worker", "worktrees/root/worker"]) repo(name, { files: { "t3.json": JSON.stringify(gate) } });
const coder = { instanceId: "local", model: "example", options: [{ id: "enabled", value: false }] };
const args = ["--worktree", `worker=${member}`];
const launch = [...args, "--base", "feature"];
const system = [...launch, "--system", "root,worker"];
const topics = "engineering/system/rules";
const shared = join(feature, "engineering/system/rules.md");
const overview = join(feature, "engineering/system/overview.md");
const project = (workspaceRoot) => ({ workspaceRoot });
const template = (file) => readFileSync(new URL(`../../skills/project-bootstrap/${file}`, import.meta.url), "utf8");
const example = (file) => /^```json\n([^]*?)^```$/m.exec(template(file))[1];
// The program that is refused before it starts.
const branch = "program/preflight";
const worktrees = () => [root, worker].map((path) => git(path, "worktree", "list", "--porcelain"));
const marker = join(tmp, "setup");
const prepare = (resume) => setupOf(root, branch, "feature", "preflight", resume, issue).run();
const missingGate = /worker at .*has no script named ci/;
let rootSha, sha, bases, heads, before; // what a scenario commits or reads for the ones after it

test("a single project passes, and a worktree of a root shows where each member is checked and at which commit", async () => {
  ok(check([], undefined, root)); // a single project
  git(root, "worktree", "add", "-qb", "feature", feature);
  git(worker, "worktree", "add", "-qb", "feature", member);
  write(feature, "epic.json", { repos: { ...repos, root: { path: ".", coder } } });
  rootSha = commit(feature);
  write(other, "t3.json", {});
  write(root, "t3.json", {});
  const output = ok(check());
  for (const value of [root, feature, rootSha, worker, git(worker, "rev-parse", "HEAD")]) assert.ok(output.includes(value));
  assert.ok(!output.includes(other));
  assert.doesNotMatch(output, /local changes/);
});

test("a member is checked in the worktree given for it, which must be a worktree of that member, given once", async () => {
  write(worker, "t3.json", {});
  fails(check(), /worker\/t3.json has no script named ci/);
  write(member, "t3.json", { scripts: [{ name: "ci", command: "updated" }] });
  sha = commit(member);
  const updated = ok(check(args));
  assert.ok(updated.includes(member) && updated.includes(sha));
  fails(check(["--worktree", `worker=${other}`]), /not a worktree/);
  fails(check([...args, ...args]), /distinct member/);
  fails(check(["--worktree", `wrong=${member}`]), /distinct member/);
  write(member, "t3.json", {});
  fails(check(args), /feature\/t3.json has no script named ci/);
  write(member, "t3.json", gate);
  assert.match(ok(check(args)), /local changes/);
});

test("a launch at a base refuses working files that differ from it, and names the route and where each member starts", async () => {
  fails(check(launch), /worker at .*differ.*worker\/feature\/t3.json/);
  git(member, "restore", "t3.json");
  const selected = ok(check([...launch, "--t3"], [{ workspaceRoot: root }, { workspaceRoot: worker }]));
  assert.match(selected, /registered in T3/);
  assert.match(selected, /Program route at feature: epic/);
  for (const revision of [rootSha, sha]) assert.ok(selected.includes(`starts at ${revision}`));
  const mismatch = check(["--base", "HEAD"]);
  fails(mismatch, /differ.*epic.json/);
  assert.match(mismatch.stdout, /HEAD: review-loop/);
});

test("the shared rules, the overview and each topic are committed regular files, and a topic says when it applies", async () => {
  mkdirSync(join(feature, topics), { recursive: true });
  fails(check(system), /rules\.md/);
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
});

test("an untracked file the status hides is a local change, and an ignored map differs from the base", async () => {
  git(feature, "config", "status.showUntrackedFiles", "no");
  writeFileSync(join(feature, "note"), "draft");
  assert.match(ok(check(launch)), /local changes/);
  git(root, "restore", "t3.json");
  writeFileSync(join(root, ".git/info/exclude"), "epic.json\n");
  write(root, "epic.json", { repos: { root: repos.root } });
  ok(check([], undefined, root));
  fails(check(["--base", "HEAD"], undefined, root), /differ.*epic.json/);
});

// Compare the linked working copy at handoff. Launch from main using only the chosen commit.
test("the goal of a program is a committed, nonempty regular file inside the root", async () => {
  const goal = join(feature, "PRD.md");
  const goalArgs = [...launch, "--goal", "PRD.md"];
  const start = (file) => check(["--launch", "program", "--base", "feature", "--goal", file, "--t3"],
    [{ workspaceRoot: root }, { workspaceRoot: worker }], root);
  writeFileSync(join(root, ".git/info/exclude"), "PRD.md\n");
  writeFileSync(goal, "Draft");
  fails(check(goalArgs), /PRD.md/);
  fails(start("PRD.md"), /PRD.md/);
  writeFileSync(join(root, ".git/info/exclude"), "");
  writeFileSync(goal, " \n");
  commit(feature);
  fails(start("PRD.md"), /PRD.md/);
  writeFileSync(goal, "# Product");
  symlinkSync("PRD.md", join(feature, "alias"));
  commit(feature);
  ok(check(goalArgs));
  ok(start("engineering/system/overview.md"));
  fails(start("alias"), /regular file/);
  fails(start("../worker/t3.json"), /inside the root/);
  fails(start(" "), /--goal/);
  writeFileSync(goal, "Uncommitted change");
  fails(check(goalArgs), /differ.*PRD.md/);
  ok(start(join(root, "PRD.md")));
  rmSync(goal);
  symlinkSync("engineering/system/overview.md", goal);
  fails(check(goalArgs), /regular file/);
  git(feature, "restore", "PRD.md");
});

test("a project whose gate or goal git ignores passes on its working files and fails at a commit", async () => {
  const only = join(tmp, "o", "one");
  git(tmp, "init", "-qb", "main", only);
  writeFileSync(join(only, ".gitignore"), "t3.json\n");
  write(only, "t3.json", gate);
  commit(only);
  ok(check([], undefined, only));
  fails(check(["--base", "HEAD"], undefined, only), /t3.json/);
  writeFileSync(join(only, ".git/info/exclude"), "PRD.md\n");
  writeFileSync(join(only, "PRD.md"), "Local draft");
  fails(check(["--goal", "PRD.md", "--t3"], [{ workspaceRoot: only }], only), /PRD.md/);
});

test("every member is an active project of T3 at its main checkout: its worktree, an archived or a deleted one is none", async () => {
  write(member, "t3.json", gate);
  const registered = [...args, "--t3"];
  assert.match(ok(check(registered, [project(root), project(worker)])), /registered in T3/);
  fails(check(registered, [project(feature), project(member)]), /No active T3 project at .*root, .*worker/);
  for (const field of ["archivedAt", "deletedAt"])
    fails(check(registered, [project(root), { ...project(worker), [field]: "today" }]), /No active T3 project at .*worker/);
});

test("an invalid field of the map is refused by the CLI, by an epic and by a program, which makes no branch", async () => {
  for (const [field, value] of [
    ["roadmap", 2], ["about", 23], ["about", null], ["coder", "x"], ["coder", false], ["coder", {}],
    ["coder", { ...coder, options: {} }], ["coder", { ...coder, options: [{ id: "enabled", value: 1 }] }],
    ["sharedChecks", "checks"], ["sharedChecks", ["checks/*"]], ["sharedChecks", ["../checks"]], ["sharedChecks", ["/checks"]],
  ]) {
    write(root, "epic.json", field === "roadmap" ? { repos, roadmap: value } : { repos: { ...repos, worker: { ...repos.worker, [field]: value } } });
    commit(root);
    const message = new RegExp(field);
    fails(check([], undefined, root), message);
    await assert.rejects(configOf(root).run(), message);
    await assert.rejects(setupOf(root, "program/invalid", undefined, "invalid", undefined, issue).run(), message);
    assert.equal(git(root, "branch", "--list", "program/invalid"), "");
  }
});

// With no project commands or live registration.
test("a shared check is the literal path in the selected commit, and a change under it sends the member to CI again", async () => {
  const declare = (...sharedChecks) => write(feature, "epic.json", { repos: { ...repos, worker: { ...repos.worker, sharedChecks } } });
  mkdirSync(join(feature, "checks"));
  writeFileSync(join(feature, "checks/jobs"), "exit 0");
  declare("checks/job");
  const typo = commit(feature);
  write(member, "t3.json", { scripts: [{ name: "ci", command: 'sh "$EPIC_ROOT/checks/jobs"' }] });
  const { ci } = await gateIn(member, commit(member));
  writeFileSync(join(feature, "checks/job"), "exit 0");
  const warned = check(system);
  ok(warned);
  assert.match(warned.stderr, /Warning: worker\.sharedChecks path "checks\/job"/);
  assert.ok(warned.stderr.includes(typo));
  rmSync(join(feature, "checks/job"));
  writeFileSync(join(feature, "checks/jobs"), "exit 1");
  const broken = commit(feature);
  assert.equal(spawnSync("sh", ["-c", ci], { cwd: member, env: { ...process.env, EPIC_ROOT: feature } }).status, 1);
  const changed = (a, b) => changedChecks(feature, a, b, ["worker"]);
  assert.deepEqual(await changed(typo, broken), []);
  declare("checks/jobs", "engineering/system/rules");
  const fixed = commit(feature);
  const checked = check(system);
  ok(checked);
  assert.equal(checked.stderr, "");
  assert.deepEqual(await changed(broken, fixed), ["worker"]);
  writeFileSync(join(feature, "checks/jobs"), "exit 0");
  const repaired = commit(feature);
  assert.deepEqual(await changed(fixed, repaired), ["worker"]);
  rmSync(join(feature, "epic.json"));
  assert.deepEqual(await changed(repaired, commit(feature)), ["worker"]);
  fails(check(system), /Expected --system root,worker, got root \(review-loop\)/);
  assert.match(ok(check(["--base", "feature", "--system", "root"])), /feature: review-loop/);
});
