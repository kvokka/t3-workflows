// The tasks of this repository (tasks.toml).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

test("no task has the body of a script", () => {
  const tasks = Object.entries(Bun.TOML.parse(readFileSync(join(import.meta.dirname, "../../tasks.toml"), "utf8")));
  assert.ok(tasks.length);
  for (const [name, { run = [] }] of tasks) for (const line of [run].flat()) assert.doesNotMatch(line, /\n/, name);
});

test("the CI actions and workflows use the release of the shared checks that mise installs", () => {
  const read = (path) => readFileSync(join(import.meta.dirname, "../..", path), "utf8");
  const shared = "kvokka/gh-workflows";
  const key = `github:${shared}`;
  const version = Bun.TOML.parse(read("mise.toml")).tools[key];
  assert.equal(version, `v${Bun.TOML.parse(read("mise.lock")).tools[key][0].version}`);
  const uses = [];
  for (const file of new Bun.Glob(".github/workflows/*.{yaml,yml}").scanSync({ cwd: join(import.meta.dirname, "../..") })) {
    for (const job of Object.values(Bun.YAML.parse(read(file)).jobs))
      for (const { uses: ref } of [job, ...(job.steps ?? [])])
        if (ref?.startsWith(shared + "/")) {
          const [path, tag] = ref.split("@");
          assert.equal(tag, version, path);
          uses.push(path.slice(shared.length + 1));
        }
  }
  assert.deepEqual(uses.sort(), [".github/actions/checks",
    ".github/workflows/git-hooks.yml", ".github/workflows/laws-and-docs.yml"]);
});

test("the scheduler gets real programs to link into each isolated home", () => {
  const workflow = Bun.YAML.parse(readFileSync(join(import.meta.dirname, "../../.github/workflows/checks.yml"), "utf8"));
  const setup = workflow.jobs.checks.steps.find((step) => step.uses?.startsWith("jdx/mise-action@"));
  assert.equal(setup?.with.add_shims_to_path, false);
});
