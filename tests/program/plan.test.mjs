// The plan of a program: the commit and the goal its architect starts from, the file it keeps the plan in, and what
// planning may commit before a build is reviewed from there.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { GATE, sandbox, tasks } from "../support/repos.mjs";
import { beforeStep, commands, fakeAgent, git, records } from "../support/runtime.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const { default: program } = await import("../../program.mjs");
const { programChanges } = await import("../../src/planning/changes.mjs");

const { repo, cleanup } = sandbox("program-plan");
after(cleanup);
T3.runs = () => Effect.succeed([]);
let scenarios = 0;
const save = (path, file, text = "changes") => {
  mkdirSync(dirname(join(path, file)), { recursive: true });
  writeFileSync(join(path, file), text);
  git(path, "add", file);
  git(path, "commit", "-qm", "work");
  return git(path, "rev-parse", "HEAD");
};
// A product with its goal in docs/goal.md, and the program's issue, which has no milestone. `run(id, more)` plans the
// first milestone of the program `id`.
const product = () => {
  records.clear();
  T3.tags = () => Effect.void;
  const name = `product${++scenarios}`;
  const project = repo(name, { files: { "docs/goal.md": "# Export", "tasks.toml": GATE }, origin: true });
  const issue = `https://github.com/o/${name}/issues/1`;
  fakeGitHub(`https://github.com/o/${name}`).issue(issue, { title: "Export" });
  const goal = join(project, "docs", "goal.md");
  return { project, goal, run: (id, more) => program.body({ project, issue, goal, ...more }, { id }).run() };
};
const plan = { done: false, title: "Export", task: "Export", note: "Planned" };

test("a program whose goal is its own plan, or whose plan is behind a link, stops before it makes a branch", async () => {
  const p = product();
  save(p.project, "ROADMAP.md", "# Plan");
  for (const goal of ["ROADMAP.md", "./docs/../ROADMAP.md", join(p.project, "ROADMAP.md")])
    await assert.rejects(p.run("overlap", { goal }), /a program keeps its plan in ROADMAP.md/);
  git(p.project, "rm", "-q", "ROADMAP.md");
  symlinkSync("docs/goal.md", join(p.project, "ROADMAP.md"));
  git(p.project, "add", ".");
  git(p.project, "commit", "-qm", "docs: link the plan");
  await assert.rejects(p.run("linked"), /The plan needs a regular file inside the repository/);
  assert.equal(git(p.project, "branch", "--list", "program/*"), "");
});

test("the architect plans on the commit selected at the start, with the goal by its path, and an explicit restart takes the goal it is given", async () => {
  const p = product();
  const selected = git(p.project, "rev-parse", "HEAD");
  T3.tags = () => Effect.sync(() => save(p.project, "docs/goal.md", "# Different goal"));
  T3.agent = fakeAgent((_, { title, brief }) => {
    assert.notEqual(git(p.project, "rev-parse", "HEAD"), selected);
    assert.equal(git(p.project, "rev-parse", "program/custom"), selected);
    assert.match(title, /^Export · milestone/);
    assert.ok(brief.includes("docs/goal.md") && !brief.includes(p.goal));
    throw new Error("planner reached");
  });
  await assert.rejects(p.run("custom"), /planner reached/);
  commands.runs.custom = { run: { status: "failed", endedAt: "now" }, steps: [] };
  await program.onEnd({ project: p.project }, { id: "custom", outcome: "failed" }).run();
  T3.tags = () => Effect.void;
  await assert.rejects(p.run("next", { program: "custom", goal: "ROADMAP.md" }), /a program keeps its plan in ROADMAP.md/);
  T3.agent = fakeAgent((_, { brief }) => {
    assert.ok(brief.includes("Sell from a cart") && !brief.includes("docs/goal.md"));
    throw new Error("planner reached again");
  });
  await assert.rejects(p.run("next", { program: "custom", goal: "Sell from a cart" }), /planner reached again/);
});

test("the architect gets the contract of the stand's tasks only where the project has none", async () => {
  const p = product();
  const briefs = [];
  T3.agent = fakeAgent((_, { brief }) => { briefs.push(brief); throw new Error("planned"); });
  await assert.rejects(p.run("bare"), /planned/);
  save(p.project, "tasks.toml", tasks({ check: "true", "stand:up": "true", "stand:down": "true" }));
  await assert.rejects(p.run("standing"), /planned/);
  assert.deepEqual(briefs.map((brief) => /`STAND_STATE`/.test(brief)), [true, false]);
  for (const brief of briefs) {
    assert.match(brief, /each QA action.*stand:up.*prerequisites.*fresh/s);
    assert.match(brief, /QA leaves the stand running.*disposable instance.*after shutdown/s);
  }
});

test("code a planner committed before an interruption does not become the next build's review base", async () => {
  const p = product();
  const start = git(p.project, "rev-parse", "HEAD");
  const violation = /Planning changed service\.js.*review loop of the platform/;
  const told = [];
  let path;
  T3.agent = fakeAgent((_, { workspace, brief }) => {
    told.push(brief);
    if (workspace) save(path = workspace.worktreePath, "service.js");
    return { outcome: "done", value: plan };
  });
  // The architect is told on each turn it has left. Its last one ends the program.
  await assert.rejects(p.run("guard"), violation);
  assert.ok(told.length > 1 && told.slice(1).every((brief) => violation.test(brief)));
  await program.onEnd({ project: p.project }, { id: "guard", outcome: "stopped" }).run();
  assert.deepEqual(records.get("program/guard/planning"), { platform: start });
  T3.agent = fakeAgent((_, { brief }) => {
    if (!violation.test(brief)) return { outcome: "done", value: plan };
    git(path, "revert", "--no-edit", "HEAD");
    save(path, "ROADMAP.md");
    save(path, "engineering/decisions.md");
    return { outcome: "done", value: { done: false, stop: "stop here", note: "" } };
  });
  await assert.rejects(p.run("continuation", { program: "guard" }), /owner directed the program to stop/);
  assert.ok(!records.has("program/guard/planning"));
});

test("a commit that lands after the architect has ended is no plan of the program", async (t) => {
  const p = product();
  const { step } = T3;
  t.after(() => { T3.step = step; });
  let path, planned, later;
  T3.agent = fakeAgent((_, { workspace }) => {
    if (workspace) planned = save(path = workspace.worktreePath, "ROADMAP.md");
    return { outcome: "done", value: plan };
  });
  beforeStep("plan-files-1", () => { later = save(path, "engineering/decisions.md"); });
  await assert.rejects(p.run("late"), ({ message }) => message.includes(`Expected a clean program/late in ${path} at ${planned}, found program/late at ${later}`));
});

test("planning may commit the plan and the shared documents, and no guide, script, workflow, link or change of a member", async () => {
  const p = product();
  const branch = "program/p";
  git(p.project, "switch", "-qc", branch);
  const member = repo(`member${scenarios}`, { branch });
  const planning = { platform: git(p.project, "rev-parse", "HEAD"), member: git(member, "rev-parse", "HEAD") };
  const refused = async () => (await programChanges({ planning, places: { platform: p.project, member } }, branch, { head: git(p.project, "rev-parse", "HEAD"), dirty: 0 }, false, true, "run").run()).refused;
  for (const file of ["ROADMAP.md", "GLOSSARY.md", "COMPONENTS.md", "engineering/decisions.md", "engineering/docs/platform/README.md"]) save(p.project, file);
  assert.equal(await refused(), "");
  const undo = () => git(p.project, "revert", "--no-edit", "HEAD");
  for (const file of ["README.md", "docs/usage.md", "PRD.md", ".github/workflows/test.yml", "test.sh", "engineering/check.mjs"]) {
    save(p.project, file);
    assert.ok((await refused()).includes(`Planning changed ${file}`), file);
    undo();
  }
  // A document that can run, or that stands for another file, is none.
  const tool = (path) => writeFileSync(path, "#!/bin/sh\n", { mode: 0o755 });
  for (const make of [tool, (path) => symlinkSync("../tasks.toml", path)]) {
    make(join(p.project, "engineering", "tool.md"));
    git(p.project, "add", ".");
    git(p.project, "commit", "-qm", "work");
    assert.match(await refused(), /Planning changed engineering\/tool\.md/);
    undo();
  }
  git(p.project, "mv", "tasks.toml", "engineering/assumptions.md");
  git(p.project, "commit", "-qm", "rename");
  assert.match(await refused(), /Planning changed tasks\.toml/);
  undo();
  save(member, "service.js");
  assert.match(await refused(), /Planning changed member from \w+ to \w+/);
});
