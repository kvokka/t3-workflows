// The plan stays in the root, separate from the committed goal the architect receives.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeAgent, git, records } from "./test-runtime.mjs";
import { checkRoadmap, mapAt } from "./project.mjs";

const tmp = mkdtempSync(join(tmpdir(), "program-plan-"));
process.env.HOME = process.env.TMPDIR = tmp;
const root = join(tmp, "o", "product");
const goal = join(root, "docs", "goal.md");
const commit = (roadmap) => {
  writeFileSync(join(root, "epic.json"), JSON.stringify({ repos: { root: { path: "." } }, roadmap }));
  git(root, "add", ".");
  git(root, "commit", "-qm", "docs: plan export");
  return git(root, "rev-parse", "HEAD");
};

try {
  mkdirSync(join(root, "docs"), { recursive: true });
  git(root, "init", "-qb", "main");
  writeFileSync(goal, "# Export");
  writeFileSync(join(root, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
  symlinkSync("../outside", join(root, "outside"));
  symlinkSync("docs", join(root, "alias"));
  symlinkSync("docs/goal.md", join(root, "link"));
  for (const path of ["PRD.md", "t3.json", "./epic.json", ".git/config", "../plan.md", goal, "alias/goal.md", "outside/plan", "link"]) {
    await assert.rejects(checkRoadmap(root, path), /roadmap/);
    await assert.rejects(mapAt(root, false, commit(path)), /roadmap/);
  }

  commit("docs/../docs/goal.md");
  T3.stop = (reason) => Effect.fail(new Error(reason));
  const { default: program } = await import("../program.mjs");
  const { checkMap } = await import("./program-places.mjs");
  const run = (id) => program.body({ root, goal }, { id }).run();
  await assert.rejects(run("overlap"), /roadmap/);
  assert.equal(git(root, "branch", "--list", "program/overlap"), "");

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
  // An explicit restart may change the goal. The saved title must not override that choice.
  process.env.PATH = `${tmp}:${process.env.PATH}`;
  writeFileSync(join(tmp, "t3"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  T3.tags = () => Effect.void;
  T3.runs = () => Effect.succeed([]);
  await assert.rejects(program.body({ root, program: "custom", goal: "planning/next.txt" }, { id: "next" }).run(), /roadmap/);
  // The same collision introduced by a milestone is refused before merge and at completion.
  await assert.rejects(checkMap({ root, goal }, "HEAD", { places: { root } }).run(), /roadmap/);

  // A planner's code committed before interruption must not become the next build's review base.
  const planning = commit("planning/next.txt");
  const plan = { done: false, title: "Export", task: "Export", note: "Planned" };
  const save = (path, file) => {
    writeFileSync(join(path, file), "changes");
    git(path, "add", file);
    git(path, "commit", "-qm", "work");
  };
  let path;
  const told = [];
  T3.agent = fakeAgent((_, { workspace, brief }) => {
    told.push(brief);
    if (workspace) save(path = workspace.worktreePath, "service.js");
    return { outcome: "done", value: plan };
  });
  const violation = /Planning changed service\.js.*root review-loop/;
  // The architect is told on each turn it has left. Its last one ends the program.
  await assert.rejects(run("guard"), violation);
  assert.ok(told.length > 1 && told.slice(1).every((brief) => violation.test(brief)));
  await program.onEnd({}, { id: "guard", outcome: "stopped" }).run();
  assert.deepEqual(records.get("program/guard/planning"), { root: planning });
  const resume = () => program.body({ root, program: "guard", goal }, { id: "continuation" }).run();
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

  const { programChanges } = await import("./plan-changes.mjs");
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
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
