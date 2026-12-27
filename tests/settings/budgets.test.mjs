// The time budgets of a project, from the environment of the server and `[env]` of its mise.toml, as mise reads them.
import assert from "node:assert/strict";
import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { repo, cleanup } = sandbox("budgets");
after(cleanup);
const { budgetsFrom, budgetsIn } = await import("../../workflows/src/project/budgets.mjs");

// The budgets with these lines in mise.toml (none without lines) and these variables in the environment.
const budgets = async (lines, env = {}) => {
  Object.assign(process.env, env);
  try {
    return budgetsFrom(lines?.join("\n"), "/o/shop");
  } finally {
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

test("a mise.toml that links to another file of the repository has the budgets of that one, and no link leads out of it", async () => {
  const project = repo("linked", { files: { "config/mise.toml": "[env]\nCI_BUDGET_SECONDS = 450\n", note: "text" } });
  const at = (target) => {
    rmSync(join(project, "mise.toml"), { force: true });
    symlinkSync(target, join(project, "mise.toml"));
    git(project, "add", "-A");
    git(project, "commit", "-qm", "chore: link");
    return budgetsIn(project, git(project, "rev-parse", "HEAD"));
  };
  assert.deepEqual(await at("config/mise.toml"), { ci: 450, test: 20 });
  // Each of these also opens the file for a program.
  symlinkSync("./config", join(project, "current"));
  symlinkSync("..", join(project, "config/up"));
  for (const target of ["current/mise.toml", "./config/mise.toml", "config/./mise.toml", "config//mise.toml", "config/../config/mise.toml", "./current/up/config/mise.toml", "config/up/current/mise.toml"]) {
    assert.deepEqual(await at(target), { ci: 450, test: 20 }, target);
    assert.match(readFileSync(join(project, "mise.toml"), "utf8"), /450/, target);
  }
  for (const target of ["note/../config/mise.toml", "config/mise.toml/.", "config/up/../mise.toml", "config/mise.toml/none", "../mise.toml", "/etc/hostname", "mise.toml", "config", "nowhere"]) await assert.rejects(at(target), /mise\.toml at \w+ in \S+ is a link to no file of the repository/, target);
});

test("the budgets are those of a commit, whatever the working file says", async () => {
  const project = repo("shop", { files: { "mise.toml": "[env]\nCI_BUDGET_SECONDS = 900\n" } });
  const head = git(project, "rev-parse", "HEAD");
  writeFileSync(join(project, "mise.toml"), "[env]\nCI_BUDGET_SECONDS = 1\n");
  assert.deepEqual(await budgetsIn(project, head), { ci: 900, test: 20 });
});
