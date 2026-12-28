// install.sh, as a person runs it in a clone: with the skills of this repository, a home of its own and a played Bun.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";

const { dir, cleanup } = sandbox("install");
after(cleanup);
const root = join(import.meta.dirname, "../..");
const CLIENTS = [".claude/skills", ".agents/skills"];
const SKILLS = ["epic", "review-loop"];

let made = 0;
const machine = (bun = 'echo "$PWD $*" >> "$HOME/called"') => {
  const home = join(dir, `home-${++made}`), clone = join(home, "a clone"), bin = join(home, "bin");
  mkdirSync(join(clone, "workflows"), { recursive: true });
  mkdirSync(bin);
  cpSync(join(root, "install.sh"), join(clone, "install.sh"));
  cpSync(join(root, "skills"), join(clone, "skills"), { recursive: true });
  writeFileSync(join(bin, "bun"), `#!/bin/sh\n${bun}\n`, { mode: 0o755 });
  const install = () => spawnSync(join(clone, "install.sh"), { cwd: dir, encoding: "utf8", env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } });
  return { home, clone, install };
};
const skillOf = (home, client, name) => readFileSync(join(home, client, name, "SKILL.md"), "utf8");

test("an installation gets the package of the workflows and gives each client every skill", () => {
  const { home, clone, install } = machine();
  const { status, stderr } = install();
  assert.deepEqual([status, stderr], [0, ""]);
  assert.equal(readFileSync(join(home, "called"), "utf8"), `${clone} install --frozen-lockfile --production --ignore-scripts --cwd workflows\n`);
  for (const client of CLIENTS) {
    assert.deepEqual(readdirSync(join(home, client)).sort(), SKILLS);
    for (const name of SKILLS) assert.equal(skillOf(home, client, name), readFileSync(join(root, "skills", name, "SKILL.md"), "utf8"));
  }
});

test("an update replaces the skills whole, also a link to another clone, and leaves that clone and other skills alone", () => {
  const { home, clone, install } = machine();
  const other = join(home, "other");
  cpSync(join(clone, "skills"), other, { recursive: true });
  for (const client of CLIENTS) {
    mkdirSync(join(home, client, "own"), { recursive: true });
    mkdirSync(join(home, client, "review-loop"));
    writeFileSync(join(home, client, "review-loop/gone.md"), "");
    symlinkSync(join(other, "epic"), join(home, client, "epic"));
  }
  writeFileSync(join(clone, "skills/epic/SKILL.md"), "new");
  assert.equal(install().status, 0);
  assert.equal(install().status, 0, "again");
  for (const client of CLIENTS) {
    assert.deepEqual(readdirSync(join(home, client)).sort(), ["epic", "own", "review-loop"]);
    assert.equal(lstatSync(join(home, client, "epic")).isSymbolicLink(), false);
    assert.equal(skillOf(home, client, "epic"), "new");
    assert.deepEqual(readdirSync(join(home, client, "review-loop")), ["SKILL.md"]);
  }
  assert.notEqual(readFileSync(join(other, "epic/SKILL.md"), "utf8"), "new");
});

test("an installation that Bun refuses fails and installs no skill", () => {
  const { home, install } = machine('echo "no network" >&2; exit 7');
  const { status, stderr } = install();
  assert.deepEqual([status, stderr], [7, "no network\n"]);
  for (const client of CLIENTS) assert.equal(existsSync(join(home, client)), false);
});
