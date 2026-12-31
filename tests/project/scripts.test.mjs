// The commands a project gives the workflows through mise, read as data.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { GATE, MISE, sandbox, useMise } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { checkGates, gateIn, scriptsIn } = await import("../../src/project/scripts.mjs");
const CI = "MISE_OVERRIDE_CONFIG_FILENAMES=mise.toml mise run --continue-on-error check";
const project = (t, source) => {
  const { repo, cleanup } = sandbox("scripts");
  t.after(cleanup);
  const path = repo("shop", { files: source === undefined ? {} : { "tasks.toml": source } });
  const write = (value) => writeFileSync(join(path, "tasks.toml"), value);
  return { path, write, head: git(path, "rev-parse", "HEAD") };
};

test("only the committed tasks count when reading a revision", async (t) => {
  const { head, path, write } = project(t, GATE);
  write('lint = "true"');
  assert.equal(await gateIn(path, head), CI);
  await assert.rejects(gateIn(path), /has no mise check task/);
});

test("a gate that must be the committed one is refused while the working file differs, is gone or was never committed", async (t) => {
  const { head, path, write } = project(t, GATE);
  const differs = /Working files differ from .*tasks\.toml/;
  assert.equal(await gateIn(path, head, true), CI);
  write('check = "false"');
  await assert.rejects(gateIn(path, head, true), differs);
  rmSync(join(path, "tasks.toml"));
  await assert.rejects(gateIn(path, head, true), differs);
  git(path, "rm", "-q", "--cached", "tasks.toml");
  writeFileSync(join(path, ".git/info/exclude"), "tasks.toml\n");
  git(path, "commit", "-qm", "no gate");
  write(GATE);
  assert.equal(git(path, "status", "--porcelain"), "");
  await assert.rejects(gateIn(path, git(path, "rev-parse", "HEAD"), true), differs);
});

test("a gate is the committed one in each form that Git gives its file in a checkout", async (t) => {
  for (const [name, attributes, settings, links] of [["ends of lines", "*.toml text eol=crlf"], ["a keyword", "*.toml ident"], ["a link", "*.toml text eol=crlf", [], true], ["no links", "", ["core.symlinks", "false"], true]]) {
    const { path, write } = project(t, `${GATE}# $Id$\n`);
    if (links) {
      git(path, "mv", "tasks.toml", "config.toml");
      symlinkSync("config.toml", join(path, "tasks.toml"));
    }
    writeFileSync(join(path, ".gitattributes"), `${attributes}\n`);
    git(path, "add", ".");
    git(path, "commit", "-qm", "a form");
    const head = git(path, "rev-parse", "HEAD");
    if (settings?.length) git(path, "config", ...settings);
    for (const file of ["tasks.toml", ...(links ? ["config.toml"] : [])]) {
      rmSync(join(path, file));
      git(path, "restore", file);
    }
    assert.equal(git(path, "status", "--porcelain"), "", name);
    assert.equal(await gateIn(path, head, true), CI, name);
    // A rule that came later leaves the ends of lines that a commit has.
    if (name === "a keyword") {
      write(`${GATE.trim()}\r\n`);
      writeFileSync(join(path, ".gitattributes"), "");
      git(path, "-c", "core.autocrlf=false", "commit", "-qam", "other ends");
      writeFileSync(join(path, ".gitattributes"), "* text=auto\n");
      git(path, "commit", "-qam", "a rule");
      assert.equal(git(path, "status", "--porcelain"), "");
      assert.equal(await gateIn(path, "HEAD", true), CI);
      write(`${GATE}# $Id$\r\n`);
      writeFileSync(join(path, ".gitattributes"), "");
      git(path, "-c", "core.autocrlf=false", "commit", "-qam", "a keyword and other ends");
      writeFileSync(join(path, ".gitattributes"), "*.toml text=auto ident\n");
      git(path, "commit", "-qam", "both rules");
      const fresh = `${path}-fresh`;
      git(path, "worktree", "add", "-q", "--detach", fresh);
      assert.equal(git(fresh, "status", "--porcelain"), "");
      assert.equal(await gateIn(fresh, "HEAD", true), CI);
      // Nobody may trust the status of a file that Git was told not to look at.
      git(fresh, "update-index", "--assume-unchanged", "tasks.toml");
      assert.equal(await gateIn(fresh, "HEAD", true), CI);
      writeFileSync(join(fresh, "tasks.toml"), `${GATE.trim()}\r\n`);
      await assert.rejects(gateIn(fresh, "HEAD", true), /Working files differ/);
    }
    if (name === "a link") write('check = "true"'), await assert.rejects(gateIn(path, head, true), /Working files differ/);
  }
});

test("a gate behind a link is that of the committed target, also where Git was told not to look at the link", async (t) => {
  const { path, write } = project(t, GATE);
  git(path, "mv", "tasks.toml", "ci.toml");
  writeFileSync(join(path, "dev.toml"), 'check = "false"');
  const link = (target, name = "tasks.toml") => { rmSync(join(path, name), { force: true }); symlinkSync(target, join(path, name)); };
  link("ci.toml");
  git(path, "add", ".");
  git(path, "commit", "-qm", "link");
  const gate = () => gateIn(path, "HEAD", true);
  for (const mark of ["assume-unchanged", "skip-worktree"]) {
    git(path, "update-index", `--${mark}`, "tasks.toml");
    assert.equal(await gate(), CI);
    link("dev.toml");
    assert.equal(git(path, "status", "--porcelain"), "");
    await assert.rejects(gate(), /Working files differ/, mark);
    link("ci.toml");
    git(path, "update-index", `--no-${mark}`, "tasks.toml");
  }
  write("{}"); // through the link
  await assert.rejects(gate(), /Working files differ/);
  git(path, "restore", ".");
  // Another link and a folder that is one can lie on the way.
  mkdirSync(join(path, "conf"));
  git(path, "mv", "ci.toml", "conf/ci.toml");
  link("conf", "folder");
  link("folder/ci.toml", "second");
  link("second");
  git(path, "add", ".");
  git(path, "commit", "-qm", "links");
  assert.equal(await gate(), CI);
  // The folder of a developer, which Git ignores, has another gate at the same path.
  mkdirSync(join(path, "dev"));
  writeFileSync(join(path, "dev/ci.toml"), 'check = "true"');
  writeFileSync(join(path, ".git/info/exclude"), "dev/\n");
  for (const mark of ["assume-unchanged", "skip-worktree"]) {
    git(path, "update-index", `--${mark}`, "folder");
    link("dev", "folder");
    assert.equal(git(path, "status", "--porcelain"), "");
    await assert.rejects(gate(), /Working files differ/, mark);
    link("conf", "folder");
    git(path, "update-index", `--no-${mark}`, "folder");
  }
  assert.equal(await gate(), CI);
  write("{}");
  await assert.rejects(gate(), /Working files differ/);
  git(path, "restore", ".");
  link("elsewhere", "second");
  await assert.rejects(gate(), /Working files differ/);
});

test("a project without a check task has no gate, and the error names the project and the commit", async (t) => {
  const { head, path } = project(t);
  assert.deepEqual(await scriptsIn(path, head), {});
  await assert.rejects(gateIn(path, head), /shop has no mise check task/);
  await assert.rejects(checkGates({ api: { path, base: head } }), (error) => error.message.startsWith(`api at ${head}: `) && /no mise check task/.test(error.message));
});

test("a run needs a limit it can use for the CI of each project", async (t) => {
  const { path, head } = project(t, GATE);
  await checkGates({ api: { path, base: head } });
  for (const [value, works] of [["0", false], ["-1", false], ["1", true]]) {
    writeFileSync(join(path, "mise.toml"), MISE + `[env]\nCI_BUDGET_SECONDS = ${value}\n`);
    git(path, "add", ".");
    git(path, "commit", "-qm", "a limit");
    const checked = checkGates({ api: { path, base: "HEAD" } });
    await (works ? checked : assert.rejects(checked, /^Error: api at HEAD: CI_BUDGET_SECONDS must be a positive whole number of seconds/));
  }
});

test("mise checks follow the commit, including the task file behind an include", async (t) => {
  const { path, head } = project(t);
  const base = useMise(path, '[check]\ndepends = ["lint"]\n[lint]\nrun = "true"\n');
  await assert.rejects(gateIn(path, head), /no .*check/);
  assert.match(await gateIn(path, base, true), /mise run .*check$/);
  for (const file of ["mise.toml", "tasks.toml"]) {
    writeFileSync(join(path, file), "");
    assert.match(await gateIn(path, base), /mise run .*check$/);
    await assert.rejects(gateIn(path, base, true), /Working files differ/);
    git(path, "restore", file);
  }
  git(path, "switch", "-qc", "broken");
  for (const tasks of ["[check]", 'check = " "', "[check]\nrun = []", "[check]\ndepends = []", "[check"]) {
    const bad = useMise(path, tasks);
    await assert.rejects(gateIn(path, bad), /tasks.toml.*(check|TOML)/);
  }
  assert.match(await gateIn(path, base), /mise run .*check$/);
  writeFileSync(join(path, "mise.toml"), "");
  writeFileSync(join(path, "tasks.toml"), 'check = "true"');
  await assert.rejects(gateIn(path), /no .*check/);
});

test("the stand is optional, but either half alone is invalid", async (t) => {
  const { path, write } = project(t, GATE);
  for (const task of ["stand:up", "stand:down"]) {
    write(`"${task}" = "true"\n${GATE}`);
    await assert.rejects(gateIn(path), /stand:up and stand:down must be defined together/);
  }
});

test("missing includes and duplicate definitions cannot select a different check", async (t) => {
  const { path, write } = project(t, GATE);
  writeFileSync(join(path, "mise.toml"), MISE + '[tasks]\ncheck = "true"');
  await assert.rejects(gateIn(path), /duplicate task check/);
  write(GATE + GATE);
  await assert.rejects(gateIn(path), /tasks.toml does not parse/);
  rmSync(join(path, "tasks.toml"));
  await assert.rejects(gateIn(path), /task_config.includes needs .*tasks.toml/);
});

test("this repository opts into worktree setup and exposes its full check", async () => {
  const root = join(import.meta.dirname, "../..");
  assert.equal(git(root, "ls-files", "--", "t3.json"), "");
  const scripts = await scriptsIn(root);
  assert.match(scripts["worktree:setup"], /mise run --quiet worktree:setup$/);
  assert.equal(scripts.check, CI);
});

test("only committed mise tasks configure the workflows, independent of a project's T3 UI actions", async (t) => {
  const { path } = project(t);
  writeFileSync(join(path, "t3.json"), JSON.stringify({ scripts: [{ name: "ci", command: "false" },
    { name: "setup", command: "false", runOnWorktreeCreate: true }] }));
  git(path, "add", "t3.json");
  git(path, "commit", "-qm", "test: import UI actions");
  await assert.rejects(gateIn(path, "HEAD"), /has no mise check task/);
  const head = useMise(path, `check = "true"
"worktree:setup" = "true"
"stand:build" = "true"
"stand:up" = "true"
"stand:e2e" = "true"
"stand:down" = "true"`);
  const commands = await scriptsIn(path, head, true);
  assert.deepEqual(Object.keys(commands).sort(), ["check", "stand:build", "stand:down", "stand:e2e", "stand:up", "worktree:setup"]);
  assert.match(commands["stand:e2e"], /stand:e2e --$/);
  assert.match(await gateIn(path, head), /mise run .*check$/);
});
