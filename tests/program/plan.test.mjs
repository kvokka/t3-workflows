// The plan stays in the root, separate from the committed goal the architect receives.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeAgent, git, records } from "../support/runtime.mjs";
import { fakeGitHub } from "../support/github.mjs";
import { GATE, sandbox } from "../support/repos.mjs";
import { checkRoadmap, mapAt } from "../../workflows/src/project/map.mjs";

const { dir: tmp, repo, cleanup } = sandbox("program-plan");
after(cleanup);
process.env.TMPDIR = tmp;
const root = repo("product", { files: { "docs/goal.md": "# Export", "t3.json": GATE }, origin: true });
// The program's issue: it has no milestone and keeps what the program writes on it.
const issue = "https://github.com/o/product/issues/1";
fakeGitHub("https://github.com/o/product").issue(issue, { title: "Export" });
const goal = join(root, "docs", "goal.md");
const commit = (roadmap) => {
  writeFileSync(join(root, "epic.json"), JSON.stringify({ repos: { root: { path: "." } }, roadmap }));
  git(root, "add", ".");
  git(root, "commit", "-qm", "docs: plan export");
  return git(root, "rev-parse", "HEAD");
};
T3.stop = (reason) => Effect.fail(new Error(reason));
const { default: program } = await import("../../workflows/program.mjs");
const { checkMap } = await import("../../workflows/src/program/places.mjs");
const { programChanges } = await import("../../workflows/src/planning/changes.mjs");
const run = (id) => program.body({ root, issue, goal }, { id }).run();
const plan = { done: false, title: "Export", task: "Export", note: "Planned" };
const save = (path, file) => {
  writeFileSync(join(path, file), "changes");
  git(path, "add", file);
  git(path, "commit", "-qm", "work");
};
const violation = /Planning changed service\.js.*root review-loop/;
let path; // the program's worktree, where the planner of `guard` worked

test("a roadmap that is the goal, a project file, outside the root or behind a link is refused", async () => {
  symlinkSync("../outside", join(root, "outside"));
  symlinkSync("docs", join(root, "alias"));
  symlinkSync("docs/goal.md", join(root, "link"));
  for (const path of ["PRD.md", "t3.json", "./epic.json", ".git/config", "../plan.md", goal, "alias/goal.md", "outside/plan", "link"]) {
    await assert.rejects(checkRoadmap(root, path), /roadmap/);
    await assert.rejects(mapAt(root, false, commit(path)), /roadmap/);
  }
});

test("a program whose roadmap is its goal stops before it makes a branch", async () => {
  commit("docs/../docs/goal.md");
  await assert.rejects(run("overlap"), /roadmap/);
  assert.equal(git(root, "branch", "--list", "program/overlap"), "");
});

test("the architect plans on the commit selected at the start and is given the goal by its path in the root", async () => {
  const selected = commit("planning/next.txt");
  T3.tags = () => Effect.sync(() => {
    writeFileSync(goal, "# Different goal");
    commit("docs/goal.md");
  });
  T3.agent = fakeAgent((_, { title, brief }) => {
    assert.notEqual(git(root, "rev-parse", "HEAD"), selected);
    assert.equal(git(root, "rev-parse", "program/custom"), selected);
    assert.match(title, /^Export · milestone/);
    assert.match(brief, /planning\/next\.txt/);
    assert.ok(brief.includes("docs/goal.md") && !brief.includes(goal));
    throw new Error("planner reached");
  });
  await assert.rejects(run("custom"), /planner reached/);
});

// The saved title must not override that choice.
test("an explicit restart of that program takes its new goal: one that is the roadmap is refused, as it is when a milestone brings the overlap", async () => {
  process.env.PATH = `${tmp}:${process.env.PATH}`;
  writeFileSync(join(tmp, "t3"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  T3.tags = () => Effect.void;
  T3.runs = () => Effect.succeed([]);
  await assert.rejects(program.body({ root, issue, program: "custom", goal: "planning/next.txt" }, { id: "next" }).run(), /roadmap/);
  // The same collision introduced by a milestone is refused before merge and at completion.
  await assert.rejects(checkMap({ root, goal }, "HEAD", { places: { root } }).run(), /roadmap/);
});

test("a planner's code committed before an interruption does not become the next build's review base", async () => {
  const planning = commit("planning/next.txt");
  const told = [];
  T3.agent = fakeAgent((_, { workspace, brief }) => {
    told.push(brief);
    if (workspace) save(path = workspace.worktreePath, "service.js");
    return { outcome: "done", value: plan };
  });
  // The architect is told on each turn it has left. Its last one ends the program.
  await assert.rejects(run("guard"), violation);
  assert.ok(told.length > 1 && told.slice(1).every((brief) => violation.test(brief)));
  await program.onEnd({}, { id: "guard", outcome: "stopped" }).run();
  assert.deepEqual(records.get("program/guard/planning"), { root: planning });
  const resume = () => program.body({ root, issue, program: "guard", goal }, { id: "continuation" }).run();
  mkdirSync(join(path, "planning"));
  mkdirSync(join(path, "engineering"));
  T3.agent = fakeAgent((_, { brief }) => {
    if (!violation.test(brief)) return { outcome: "done", value: plan };
    git(path, "revert", "--no-edit", "HEAD");
    save(path, "planning/next.txt");
    save(path, "engineering/decisions.md");
    return { outcome: "done", value: { done: false, stop: "stop here", note: "" } };
  });
  await assert.rejects(resume(), /owner directed the program to stop/);
  assert.ok(!records.has("program/guard/planning"));
});

test("planning in that worktree may not change a guide, a workflow or a script, nor move a project file away", async () => {
  const heads = { root: git(path, "rev-parse", "HEAD") };
  const check = () => programChanges({ planning: heads, places: { root: path }, roadmap: "planning/next.txt" }, "program/guard", false, true).run();
  mkdirSync(join(path, ".github/workflows"), { recursive: true });
  for (const file of ["README.md", "docs/usage.md", ".github/workflows/test.yml", "test.sh"]) {
    save(path, file);
    assert.ok((await check()).refused.includes(`Planning changed ${file}`));
    git(path, "revert", "--no-edit", "HEAD");
  }
  git(path, "mv", "t3.json", "engineering/assumptions.md");
  git(path, "commit", "-qm", "rename");
  assert.match((await check()).refused, /Planning changed t3.json/);
});
