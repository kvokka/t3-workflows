// The Git hooks of this repository, as `mise run setup` installs and checks them (tests/hooks.sh): in a fresh clone and in a linked worktree.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { parseToml } = await import("../../workflows/src/engine/toml.mjs");
const { dir, repo, cleanup } = sandbox("hooks");
after(cleanup);
const root = join(import.meta.dirname, "../..");
// The hooks refuse a commit beside the file `bad`, and a message with this word.
const CONFIG = `default_install_hook_types: [pre-commit, commit-msg]
repos:
  - repo: local
    hooks:
      - { id: files, name: files, language: system, entry: test ! -e bad, always_run: true, pass_filenames: false }
      - { id: message, name: message, language: system, entry: sh -c '! grep bad "$1"' sh, stages: [commit-msg] }
`;
const origin = repo("origin", { files: { ".pre-commit-config.yaml": CONFIG } });
let made = 0;
const places = {
  "a fresh clone": () => { const path = join(dir, `clone-${++made}`); git(dir, "clone", "-q", origin, path); return path; },
  "a linked worktree": () => { const path = join(dir, `tree-${++made}`); git(places["a fresh clone"](), "worktree", "add", "-q", "-b", "work", path); return path; },
};
const setup = (cwd) => {
  const { status, stdout, stderr } = spawnSync(join(root, "tests/hooks.sh"), { cwd, encoding: "utf8" });
  return { status, said: stdout + stderr };
};
const commit = (cwd, message) => spawnSync("git", ["commit", "-q", "--allow-empty", "-m", message], { cwd, encoding: "utf8" });

for (const [where, make] of Object.entries(places)) {
  test(`the setup of ${where} installs both hooks, which refuse a commit by its files and by its message`, () => {
    const path = make();
    const { status, said } = setup(path);
    assert.equal(status, 0, said);
    assert.equal(commit(path, "good").status, 0);
    const head = git(path, "rev-parse", "HEAD");
    assert.match(commit(path, "bad").stderr, /message\.+Failed/);
    writeFileSync(join(path, "bad"), "");
    assert.match(commit(path, "good").stderr, /files\.+Failed/);
    assert.equal(git(path, "rev-parse", "HEAD"), head);
    assert.equal(setup(path).status, 0, "again");
  });

  test(`the setup of ${where} takes the hooks folder of the machine as it is, and names each hook that it lacks`, () => {
    for (const lacking of [[], ["pre-commit"], ["commit-msg"], ["pre-commit", "commit-msg"]]) {
      const path = make(), folder = join(dir, `machine-${made}`);
      mkdirSync(folder);
      for (const hook of ["pre-commit", "commit-msg"]) if (!lacking.includes(hook)) writeFileSync(join(folder, hook), "#!/bin/sh\n", { mode: 0o755 });
      git(path, "config", "core.hooksPath", folder);
      const { status, said } = setup(path);
      assert.deepEqual([status, said], lacking.length ? [1, `The hooks folder ${folder} lacks ${lacking.join(" ")}. Call prek from there, or unset core.hooksPath and run this again.\n`] : [0, ""]);
      for (const hook of lacking) assert.equal(existsSync(join(folder, hook)), false);
    }
  });
}

test("the setup calls that script by its path, and no task has the body of one", () => {
  const { setup, ...tasks } = parseToml(readFileSync(join(root, "tasks.toml"), "utf8"));
  assert.ok(setup.run.includes("tests/hooks.sh"));
  for (const [name, { run }] of Object.entries({ setup, ...tasks })) for (const line of [run].flat()) assert.doesNotMatch(line, /\n/, name);
});
