// What a run needs of its machine, found missing before the first session: the programs it starts, an author for its
// commits, access to push, and whether Engineering Principles takes its sessions.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { commands, git, refused } from "../support/runtime.mjs";

const { hostOf } = await import("../../workflows/src/project/host.mjs");
const { checkPresets, NOT_INSTALLED } = await import("../../workflows/src/project/principles.mjs");

const { PATH } = process.env;
afterEach(() => {
  process.env.PATH = PATH;
  commands.on = null;
});
// A project with an origin, on a machine that has the programs `names` and no others.
const machine = (t, names) => {
  const { dir, repo, cleanup } = sandbox("host");
  t.after(cleanup);
  const project = repo("shop", { origin: true });
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const name of ["sh", ...names])
    symlinkSync(PATH.split(delimiter).map((folder) => join(folder, name)).find((file) => existsSync(file)), join(bin, name));
  const play = (name, script) => writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  play("t3", "exit 1");
  process.env.PATH = bin;
  return { bin, dir, project, play };
};
const COMMON = ["git", "tail", "flock", "timeout", "true"];

test("a machine with everything passes, asks for gh and age only where a run uses them, and pushes nothing", async (t) => {
  const { bin, project } = machine(t, COMMON);
  const ready = (needs) => hostOf([project], needs).run();
  assert.equal(await ready({}), "commits by t <t@example.org>");
  await ready({ pushes: true });
  process.env.PATH = PATH;
  assert.equal(git(`${project}.git`, "for-each-ref", "--format=%(refname)"), "refs/heads/main");
  process.env.PATH = bin;
  await assert.rejects(ready({ github: true }), /^Error: gh is not on the PATH of the T3 server\. The versions that work: https:\S+install\.md#requirements$/);
  await assert.rejects(ready({ identity: "key" }), /^Error: age is not on the PATH/);
});

test("a missing flock or timeout, and one without the options a run gives it, each stop the run by name", async (t) => {
  for (const name of ["flock", "timeout"]) {
    const { project, play } = machine(t, COMMON.filter((other) => other !== name));
    await assert.rejects(hostOf([project], {}).run(), new RegExp(`${name} is not on the PATH`));
    play(name, 'echo "unknown option $1" >&2; exit 2');
    await assert.rejects(hostOf([project], {}).run(), /unknown option --v/);
  }
});

test("a repository without an author, or whose origin refuses a push, stops the run with the command that helps", async (t) => {
  const { dir, project } = machine(t, COMMON);
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tuseConfigOnly = true\n");
  await assert.rejects(hostOf([project], {}).run(), /no author for commits in .*git config --global user\.name/);
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = t\n\temail = t@example.org\n");
  git(project, "remote", "set-url", "origin", join(dir, "gone"));
  await hostOf([project], {}).run();
  await assert.rejects(hostOf([project], { pushes: true }).run(), /Git cannot push from .*shop to its origin: fatal: .*gone/);
});

test("only a machine without the plugin has no laws: a lookup that fails is no answer", async (t) => {
  const { project } = machine(t, COMMON);
  assert.equal(await checkPresets(project, ["coder"]), NOT_INSTALLED);
  commands.on = (file) => file === "claude" ? "[]" : undefined;
  assert.equal(await checkPresets(project, ["coder"]), NOT_INSTALLED);
  commands.on = (file) => file === "claude" ? refused("settings.json is broken") : undefined;
  await assert.rejects(checkPresets(project, ["coder"]), /Cannot tell whether Engineering Principles is installed.*settings\.json is broken/);
});
