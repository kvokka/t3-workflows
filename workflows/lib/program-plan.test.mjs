// The plan stays in the root, separate from the committed goal the architect receives.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeAgent, git } from "./test-runtime.mjs";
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
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
