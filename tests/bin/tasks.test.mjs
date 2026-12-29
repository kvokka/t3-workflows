// The tasks of this repository (tasks.toml).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

test("no task has the body of a script", () => {
  const tasks = Object.entries(Bun.TOML.parse(readFileSync(join(import.meta.dirname, "../../tasks.toml"), "utf8")));
  assert.ok(tasks.length);
  for (const [name, { run }] of tasks) for (const line of [run].flat()) assert.doesNotMatch(line, /\n/, name);
});
