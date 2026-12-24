// The time budgets of a project, from the environment of the server and `[env]` of its mise.toml, as mise reads them.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import "../support/runtime.mjs";

const { dir, cleanup } = sandbox("budgets");
after(cleanup);
const { budgetsIn } = await import("../../workflows/src/project/budgets.mjs");

const project = join(dir, "shop");
mkdirSync(project);
// The budgets with these lines in mise.toml (none without lines) and these variables in the environment.
const budgets = async (lines, env = {}) => {
  const file = join(project, "mise.toml");
  if (lines) writeFileSync(file, lines.join("\n"));
  Object.assign(process.env, env);
  try {
    return await budgetsIn(project);
  } finally {
    rmSync(file, { force: true });
    for (const name of Object.keys(env)) delete process.env[name];
  }
};

test("a project that sets no budget gets 300 seconds for its CI and 20 for a test", async () => {
  for (const lines of [undefined, ["[tools]", 'node = "26"'], ["[env]", 'CI_BUDGET_SECONDS = ""']])
    assert.deepEqual(await budgets(lines), { ci: 300, test: 20 });
});

test("a plain value replaces the variable of the environment, and a default fills one that is unset or empty", async () => {
  const env = { CI_BUDGET_SECONDS: "50", TEST_BUDGET_SECONDS: "5" };
  assert.deepEqual(await budgets(undefined, env), { ci: 50, test: 5 });
  assert.deepEqual(await budgets(["[env]", "CI_BUDGET_SECONDS = 900", 'TEST_BUDGET_SECONDS = "9"'], env), { ci: 900, test: 9 });
  const defaults = ["[env]", 'CI_BUDGET_SECONDS = { default = "900" }', "TEST_BUDGET_SECONDS = { default = 9 }"];
  assert.deepEqual(await budgets(defaults, env), { ci: 50, test: 5 });
  assert.deepEqual(await budgets(defaults, { CI_BUDGET_SECONDS: "" }), { ci: 900, test: 9 });
});

test("the tables of an array apply in order", async () => {
  assert.deepEqual(await budgets([
    "[[env]]", "CI_BUDGET_SECONDS = { default = 180 }", "TEST_BUDGET_SECONDS = { default = 9 }",
    "[[env]]", "CI_BUDGET_SECONDS = { default = 220 }", "TEST_BUDGET_SECONDS = 8",
  ]), { ci: 180, test: 8 });
});

test("anything but a positive whole number of seconds is an error that names the variable, wherever it was set", async () => {
  for (const name of ["CI_BUDGET_SECONDS", "TEST_BUDGET_SECONDS"]) {
    const error = new RegExp(`${name} must be a positive whole number of seconds`);
    for (const value of ["0", "-3", "2.5", '"5m"', '"1e3"', '" "', "true", "[5]", "{ default = 0 }", '{ value = "900" }'])
      await assert.rejects(budgets(["[env]", `${name} = ${value}`]), error, value);
    await assert.rejects(budgets(undefined, { [name]: "soon" }), error);
    await assert.rejects(budgets(["[[env]]", `${name} = 0`, "[[env]]", `${name} = { default = 7 }`]), error);
  }
});

test("a mise.toml that does not parse is an error, not a project without budgets", async () => {
  await assert.rejects(budgets(["[env", "CI_BUDGET_SECONDS = 900"]), /mise\.toml does not parse/);
});
