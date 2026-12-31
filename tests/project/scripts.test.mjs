// The commands a project gives the workflows through mise and T3 actions, read as data.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sandbox, useMise } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { checkGates, gateIn, scriptsIn } = await import("../../src/project/scripts.mjs");
const ci = { name: "ci", command: "make check" };
const project = (t, source) => {
  const { repo, cleanup } = sandbox("scripts");
  t.after(cleanup);
  const path = repo("shop", { files: source === undefined ? {} : { "t3.json": typeof source === "string" ? source : JSON.stringify(source) } });
  const write = (value) => writeFileSync(join(path, "t3.json"), typeof value === "string" ? value : JSON.stringify(value));
  return { path, write, head: git(path, "rev-parse", "HEAD") };
};

test("the full CI is the script `ci` of the commit, whatever the working file says, or of the working file when no commit is named", async (t) => {
  const { head, path, write } = project(t, { scripts: [ci, { name: "stack-up", command: "up" }, { name: "stack-down", command: "down" }] });
  write({ scripts: [{ ...ci, command: "true" }] });
  assert.equal(await gateIn(path, head), "make check");
  assert.deepEqual((await scriptsIn(path, head)).map((s) => s.name), ["ci", "stack-up", "stack-down"]);
  assert.equal(await gateIn(path), "true");
});

test("a gate that must be the committed one is refused while the working file differs, is gone or was never committed", async (t) => {
  const { head, path, write } = project(t, { scripts: [ci] });
  const differs = /Working files differ from .*t3\.json/;
  assert.equal(await gateIn(path, head, true), "make check");
  write({ scripts: [{ ...ci, command: "true" }] });
  await assert.rejects(gateIn(path, head, true), differs);
  rmSync(join(path, "t3.json"));
  await assert.rejects(gateIn(path, head, true), differs);
  git(path, "rm", "-q", "--cached", "t3.json");
  writeFileSync(join(path, ".git/info/exclude"), "t3.json\n");
  git(path, "commit", "-qm", "no gate");
  write({ scripts: [ci] });
  assert.equal(git(path, "status", "--porcelain"), "");
  await assert.rejects(gateIn(path, git(path, "rev-parse", "HEAD"), true), differs);
});

test("a gate is the committed one in each form that Git gives its file in a checkout", async (t) => {
  for (const [name, attributes, settings, links] of [["ends of lines", "*.json text eol=crlf"], ["a keyword", "*.json ident"], ["a link", "*.json text eol=crlf", [], true], ["no links", "", ["core.symlinks", "false"], true]]) {
    const { path, write } = project(t, `${JSON.stringify({ scripts: [ci], note: "$Id$" })}\n`);
    if (links) {
      git(path, "mv", "t3.json", "config.json");
      symlinkSync("config.json", join(path, "t3.json"));
    }
    writeFileSync(join(path, ".gitattributes"), `${attributes}\n`);
    git(path, "add", ".");
    git(path, "commit", "-qm", "a form");
    const head = git(path, "rev-parse", "HEAD");
    if (settings?.length) git(path, "config", ...settings);
    for (const file of ["t3.json", ...(links ? ["config.json"] : [])]) {
      rmSync(join(path, file));
      git(path, "restore", file);
    }
    assert.equal(git(path, "status", "--porcelain"), "", name);
    assert.equal(await gateIn(path, head, true), "make check", name);
    // A rule that came later leaves the ends of lines that a commit has.
    if (name === "a keyword") {
      write(`${JSON.stringify({ scripts: [ci] })}\r\n`);
      writeFileSync(join(path, ".gitattributes"), "");
      git(path, "-c", "core.autocrlf=false", "commit", "-qam", "other ends");
      writeFileSync(join(path, ".gitattributes"), "* text=auto\n");
      git(path, "commit", "-qam", "a rule");
      assert.equal(git(path, "status", "--porcelain"), "");
      assert.equal(await gateIn(path, "HEAD", true), "make check");
      write(`${JSON.stringify({ scripts: [ci], note: "$Id$" })}\r\n`);
      writeFileSync(join(path, ".gitattributes"), "");
      git(path, "-c", "core.autocrlf=false", "commit", "-qam", "a keyword and other ends");
      writeFileSync(join(path, ".gitattributes"), "*.json text=auto ident\n");
      git(path, "commit", "-qam", "both rules");
      const fresh = `${path}-fresh`;
      git(path, "worktree", "add", "-q", "--detach", fresh);
      assert.equal(git(fresh, "status", "--porcelain"), "");
      assert.equal(await gateIn(fresh, "HEAD", true), "make check");
      // Nobody may trust the status of a file that Git was told not to look at.
      git(fresh, "update-index", "--assume-unchanged", "t3.json");
      assert.equal(await gateIn(fresh, "HEAD", true), "make check");
      writeFileSync(join(fresh, "t3.json"), `${JSON.stringify({ scripts: [ci] })}\r\n`);
      await assert.rejects(gateIn(fresh, "HEAD", true), /Working files differ/);
    }
    if (name === "a link") write(JSON.stringify({ scripts: [{ ...ci, command: "true" }] })), await assert.rejects(gateIn(path, head, true), /Working files differ/);
  }
});

test("a gate behind a link is that of the committed target, also where Git was told not to look at the link", async (t) => {
  const { path, write } = project(t, { scripts: [ci] });
  git(path, "mv", "t3.json", "ci.json");
  writeFileSync(join(path, "dev.json"), JSON.stringify({ scripts: [{ ...ci, command: "false" }] }));
  const link = (target, name = "t3.json") => { rmSync(join(path, name), { force: true }); symlinkSync(target, join(path, name)); };
  link("ci.json");
  git(path, "add", ".");
  git(path, "commit", "-qm", "link");
  const gate = () => gateIn(path, "HEAD", true);
  for (const mark of ["assume-unchanged", "skip-worktree"]) {
    git(path, "update-index", `--${mark}`, "t3.json");
    assert.equal(await gate(), "make check");
    link("dev.json");
    assert.equal(git(path, "status", "--porcelain"), "");
    await assert.rejects(gate(), /Working files differ/, mark);
    link("ci.json");
    git(path, "update-index", `--no-${mark}`, "t3.json");
  }
  write("{}"); // through the link
  await assert.rejects(gate(), /Working files differ/);
  git(path, "restore", ".");
  // Another link and a folder that is one can lie on the way.
  mkdirSync(join(path, "conf"));
  git(path, "mv", "ci.json", "conf/ci.json");
  link("conf", "folder");
  link("folder/ci.json", "second");
  link("second");
  git(path, "add", ".");
  git(path, "commit", "-qm", "links");
  assert.equal(await gate(), "make check");
  // The folder of a developer, which Git ignores, has another gate at the same path.
  mkdirSync(join(path, "dev"));
  writeFileSync(join(path, "dev/ci.json"), JSON.stringify({ scripts: [{ ...ci, command: "true" }] }));
  writeFileSync(join(path, ".git/info/exclude"), "dev/\n");
  for (const mark of ["assume-unchanged", "skip-worktree"]) {
    git(path, "update-index", `--${mark}`, "folder");
    link("dev", "folder");
    assert.equal(git(path, "status", "--porcelain"), "");
    await assert.rejects(gate(), /Working files differ/, mark);
    link("conf", "folder");
    git(path, "update-index", `--no-${mark}`, "folder");
  }
  assert.equal(await gate(), "make check");
  write("{}");
  await assert.rejects(gate(), /Working files differ/);
  git(path, "restore", ".");
  link("elsewhere", "second");
  await assert.rejects(gate(), /Working files differ/);
});

test("a project without a check task or a ci script has no gate, and the error names the project and the commit", async (t) => {
  const { head, path } = project(t);
  assert.deepEqual(await scriptsIn(path, head), []);
  await assert.rejects(gateIn(path, head), /shop\/t3\.json has no script named ci/);
  await assert.rejects(checkGates({ api: { path, base: head } }), (error) => error.message.startsWith(`api at ${head}: `) && /no script named ci/.test(error.message));
});

test("a run needs a limit it can use for the CI of each project", async (t) => {
  const { path, head } = project(t, { scripts: [ci] });
  await checkGates({ api: { path, base: head } });
  for (const [value, works] of [["0", false], ["-1", false], ["1", true]]) {
    writeFileSync(join(path, "mise.toml"), `[env]\nCI_BUDGET_SECONDS = ${value}\n`);
    git(path, "add", ".");
    git(path, "commit", "-qm", "a limit");
    const checked = checkGates({ api: { path, base: "HEAD" } });
    await (works ? checked : assert.rejects(checked, /^Error: api at HEAD: CI_BUDGET_SECONDS must be a positive whole number of seconds/));
  }
});

test("a t3.json that cannot be taken as it reads is refused", async (t) => {
  const { path, write } = project(t);
  const scripts = (...list) => ({ scripts: list });
  for (const [source, message] of [
    ["{", /t3\.json: /],
    ["[]", /must be a JSON object/],
    [{ scripts: {} }, /scripts must be an array/],
    ['{"scripts":[],"scripts":[{"name":"ci","command":"true"}]}', /duplicate key "scripts"/],
    ['{"scripts":[{"name":"ci","command":"make","\\u0063ommand":"true"}]}', /duplicate key "command"/],
    [scripts({ command: "true" }), /needs a name and a nonblank command \(unnamed\)/],
    [scripts({ name: "ci", command: " " }), /needs a name and a nonblank command \(ci\)/],
    [scripts({ name: "ci ", command: "true" }), /needs a name/],
    [scripts(null), /needs a name/],
    [scripts(ci, { ...ci, command: "true" }), /duplicate script ci/],
    [scripts({ name: "setup", command: "npm ci", runOnWorktreeCreate: "yes" }), /runOnWorktreeCreate must be boolean/],
    [scripts({ ...ci, runOnWorktreeCreate: true }), /ci cannot run on worktree creation/],
    [scripts({ name: "stack-up", command: "up" }), /stack-up and stack-down must be defined together/],
  ]) {
    write(source);
    await assert.rejects(scriptsIn(path), message, JSON.stringify(source));
  }
});

test("a command may hold braces, quotes and what looks like a key", async (t) => {
  const command = `jq '{"name": .a, "name": .b}' "x" } {`;
  const { head, path } = project(t, { name: "shop", scripts: [{ ...ci, command }] });
  assert.equal(await gateIn(path, head), command);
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

test("importable T3 actions can refer to the same tasks without overriding them or running a setup twice", async (t) => {
  const { path, write } = project(t);
  useMise(path, '[check]\nrun = "true"\n[setup]\nrun = "true"\n');
  const setup = { name: "prepare", command: "mise run setup", runOnWorktreeCreate: true };
  const gate = { ...ci, command: "mise run check" };
  write({ scripts: [setup, gate, { name: "stack-e2e", command: "sh tests.sh" }] });
  const scripts = await scriptsIn(path);
  assert.deepEqual(scripts.filter((s) => s.runOnWorktreeCreate), [setup]);
  assert.equal(scripts.filter((s) => s.name === "ci").length, 1);
  assert.equal(scripts.find((s) => s.name === "stack-e2e").command, "sh tests.sh");
  write({ scripts: [ci] });
  await assert.rejects(gateIn(path), /ci.*conflicts.*check/);
  write({});
  assert.ok(!(await scriptsIn(path)).some((s) => s.runOnWorktreeCreate));
});

test("a stand needs a pair from the same source, even with other T3 actions", async (t) => {
  const { path, write } = project(t);
  useMise(path, 'check = "true"\n"stand:up" = "true"\n');
  write({ scripts: [{ name: "stack-down", command: "down" }] });
  await assert.rejects(gateIn(path), /stand:up and stand:down/);
});

test("an imported CI action cannot use an uncommitted or global check task", async (t) => {
  const { path, head } = project(t, { scripts: [{ ...ci, command: "mise run check" }] });
  writeFileSync(join(path, "tasks.toml"), 'check = "true"');
  await assert.rejects(gateIn(path, head), /ci refers to a missing mise task check/);
});

test("the repository's importable actions point to its own checks and worktree setup", async () => {
  const scripts = await scriptsIn(join(import.meta.dirname, "../.."));
  assert.deepEqual(scripts.filter((s) => s.runOnWorktreeCreate).map((s) => s.command), ["mise run setup"]);
  assert.deepEqual(scripts.filter((s) => s.name === "ci").map((s) => s.task), ["check"]);
});
