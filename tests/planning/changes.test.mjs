// What the commits of planning may change: the documents the repositories share. Everything else is work of a review loop.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { epicChanges, programChanges } = await import("../../workflows/src/planning/changes.mjs");
const { openGoal } = await import("../../workflows/src/program/completion.mjs");
const { dir, repo, cleanup } = sandbox("changes");
after(cleanup);

const files = { "t3.json": "{}", "service.js": "serve()", "PRD.md": "# Export", "AGENTS.md": "Read PRD.md.\nRun the tests.", "engineering/map.md": "The map." };
let path, base;
beforeEach(() => {
  rmSync(join(dir, "o"), { recursive: true, force: true });
  path = repo("platform", { files });
  base = git(path, "rev-parse", "HEAD");
});
const write = (file, text = "changed") => {
  mkdirSync(dirname(join(path, file)), { recursive: true });
  writeFileSync(join(path, file), text);
};
const commit = () => {
  git(path, "add", "-A");
  git(path, "commit", "-qm", "docs: plan");
  return git(path, "rev-parse", "HEAD");
};
// What the check of an epic's plan and that of a program's say of the commits since `base`; "" allows them.
const ofEpic = (repo = "web") => epicChanges({ path, base }, git(path, "rev-parse", "HEAD"), { repos: [{ repo }] }).run();
const ofProgram = async ({ prd = false, done = false, from = base, places = {}, goalFile = prd ? "PRD.md" : undefined } = {}) =>
  (await programChanges({ planning: { platform: from, web: from }, places: { platform: path, ...places }, bases: { platform: base }, goalFile }, "main", { head: git(path, "rev-parse", "HEAD"), dirty: 0 }, prd, done, "run").run()).refused;

test("planning may commit the documents the repositories share, a program its roadmap too, and nothing else", async () => {
  const refused = (file) => new RegExp(`^Planning changed ${file.replaceAll(".", "\\.")}\\..*restore the file to ${base}.*review loop of the platform`);
  for (const file of ["engineering/map.md", "engineering/docs/platform/seams.md", "engineering/laws/tests.md", "GLOSSARY.md", "COMPONENTS.md"]) {
    write(file);
    commit();
    assert.equal(await ofEpic(), "", file);
    assert.equal(await ofProgram(), "", file);
  }
  write("ROADMAP.md");
  commit();
  assert.match(await ofEpic(), refused("ROADMAP.md"));
  assert.equal(await ofProgram(), "");
  for (const file of ["README.md", "docs/GLOSSARY.md", "PRD.md", "AGENTS.md", "service.js", "engineering/platform.toml", ".github/workflows/test.yml"]) {
    git(path, "reset", "-q", "--hard", base);
    write(file);
    commit();
    assert.match(await ofEpic(), refused(file));
    assert.match(await ofProgram(), refused(file));
  }
  // The platform's own loop reviews everything since the epic began.
  assert.equal(await ofEpic("platform"), "");
});

test("whoever plans can put the text of the start back into an empty goal, and no other text", async () => {
  write("PRD.md", "\n");
  const from = commit();
  write("PRD.md", "# Another");
  commit();
  assert.match(await ofProgram({ prd: true, from }), /^Planning changed PRD\.md\./);
  write("PRD.md", files["PRD.md"]);
  commit();
  assert.equal(await ofProgram({ prd: true, from }), "");
});

test("the file of a goal keeps its text while the program goes on, also where planning may change that file", async () => {
  const goal = "engineering/map.md";
  // `more`: what the run knows beside the commit that the plan began at.
  const said = (from = base, more) => openGoal({ input: { project: path, goal }, setup: { worktree: path, heads: { platform: from }, bases: {} }, ...more }, git(path, "rev-parse", "HEAD")).run();
  write(goal, "A clearer map.");
  commit();
  assert.equal(await said(), "");
  for (const change of [() => git(path, "mv", goal, "engineering/plan.md"), () => write(goal, " \n")]) {
    git(path, "reset", "-q", "--hard", base);
    change();
    const lost = commit();
    const restore = /^Restore the open goal in engineering\/map\.md before planning more work\.$/;
    assert.match(await said(), restore);
    // A run before can have let the loss pass. What it had pinned tells of it, or the start of the program.
    assert.equal(await said(lost), ""); // a goal in words can look like the name of a file
    assert.match(await said(lost, { goalFile: goal }), restore);
    assert.match(await said(lost, { setup: { worktree: path, heads: { platform: lost }, bases: { platform: base } } }), restore);
    write(goal, files[goal]);
    commit();
    assert.deepEqual([await said(lost, { goalFile: goal }), await ofProgram({ from: lost, goalFile: goal })], ["", ""]);
  }
});

test("a link, an executable and a file moved to a document's name are no documents of planning", async () => {
  for (const [file, change] of [
    ["GLOSSARY.md", () => symlinkSync("service.js", join(path, "GLOSSARY.md"))],
    ["engineering/map.md", () => chmodSync(join(path, "engineering/map.md"), 0o755)],
    ["service.js", () => git(path, "mv", "service.js", "engineering/service.md")],
  ]) {
    git(path, "reset", "-q", "--hard", base);
    change();
    commit();
    for (const said of [await ofEpic(), await ofProgram()]) assert.ok(said.startsWith(`Planning changed ${file}.`), said);
  }
});

test("a program retires its PRD.md and the pointers to it only with the claim that the goal is reached, and can restore it as it was", async () => {
  write("AGENTS.md", "Run the tests.");
  commit();
  assert.equal(await ofProgram({ prd: true }), "");
  assert.match(await ofProgram(), /^Planning changed AGENTS\.md/);
  rmSync(join(path, "PRD.md"));
  const retired = commit();
  assert.equal(await ofProgram({ prd: true, done: true }), "");
  for (const options of [{ prd: true }, { done: true }]) assert.match(await ofProgram(options), /^Planning changed (?:AGENTS|PRD)\.md/);
  write("PRD.md", files["PRD.md"]);
  commit();
  assert.equal(await ofProgram({ prd: true, from: retired }), "");
  write("PRD.md", "# A smaller goal");
  commit();
  assert.match(await ofProgram({ prd: true, from: retired }), /^Planning changed PRD\.md/);
});

test("planning moves no branch of a member and stands on the commit it began from", async () => {
  const web = repo("web");
  const head = git(web, "rev-parse", "HEAD");
  assert.match(await ofProgram({ places: { web } }), new RegExp(`^Planning changed web from ${base} to ${head}`));
  git(path, "commit", "-q", "--amend", "-m", "another start");
  await assert.rejects(ofEpic(), /does not descend/);
});
