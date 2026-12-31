// The guides against the code: their reference tables name what the code takes, and their examples go through the code
// that reads such a file or input.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git, validate } from "../support/runtime.mjs";

const { commandOf } = await import("../../src/commands/commands.mjs");
const { EpicInput, Payload: Epic } = await import("../../src/epic/schema.mjs");
const { Payload: Loop } = await import("../../src/loop/schemas.mjs");
const { Payload: Program, ProgramInput } = await import("../../src/program/keys.mjs");
const { budgetsIn } = await import("../../src/project/budgets.mjs");
const { membersAt } = await import("../../src/project/platform.mjs");
const { connectedTo } = await import("../../src/project/principles.mjs");
const { scriptsIn } = await import("../../src/project/scripts.mjs");
const { loopLimits } = await import("../../src/runs/results.mjs");
const { KEYS, settingsFrom } = await import("../../src/settings/file.mjs");
const { CLIENTS, ROLES } = await import("../../src/settings/roles.mjs");
const { namesIn } = await import("../../src/settings/trusted-users.mjs");

const guide = (name) => readFileSync(new URL(`../../docs/${name}.md`, import.meta.url), "utf8");
// The table whose heading row starts with the cells `head`, as rows of cells without their code marks.
const table = (text, ...head) => {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`| ${head.join(" | ")} |`));
  assert.ok(start >= 0, `no table ${head.join(", ")}`);
  const rows = lines.slice(start + 2);
  return rows.slice(0, rows.findIndex((line) => !line.startsWith("|")))
    .map((row) => row.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim().replaceAll("`", "")));
};
const examples = (text, language) => [...text.matchAll(new RegExp(`^( *)\`\`\`${language}\\n([^]*?)^ *\`\`\`$`, "gm"))]
  .map(([, indent, body]) => body.replaceAll(new RegExp(`^${indent}`, "gm"), ""));
const settings = (source) => settingsFrom(source, "/config/settings.toml");
// The fields a workflow names when it refuses one it does not know.
const fieldsOf = (payload) => /The fields are ([\w, ]+)/.exec(validate(payload, { project: "/shop", goal: "x", misspelt: 1 }))[1].split(", ");

test("the settings reference names every key and role with the default it has", () => {
  const text = guide("settings");
  const rows = table(text, "Key", "Value", "Default");
  const roles = Object.keys(ROLES);
  assert.deepEqual(rows.map(([key]) => key), Object.entries(KEYS).flatMap(([group, keys]) => group === "roles" ? ["roles.<role>"] : keys.map((key) => `${group}.${key}`)));
  const defaults = Object.fromEntries(rows.map(([key, , value]) => [key, value]));
  assert.equal(defaults["owner.language"], JSON.stringify(settings("").language));
  for (const [client, { instance }] of Object.entries(CLIENTS)) assert.equal(defaults[`instances.${client}`], JSON.stringify(instance));
  assert.deepEqual(table(text, "Role", "Work").map(([role, , ...values]) => [role, ...values]),
    roles.map((role) => [role, ROLES[role].client, ROLES[role].model, ROLES[role].effort]));
  const values = Object.fromEntries(table(text, "Key of a role", "Values"));
  assert.deepEqual(Object.keys(values), ["client", "model", "effort"]);
});

test("each settings example loads, and the one for a single client uses no other", () => {
  const files = [...examples(guide("settings"), "toml"), ...examples(guide("connect-commands"), "toml")];
  assert.equal(files.length, 4);
  const loaded = files.map(settings);
  const alone = loaded.filter(({ roles }) => Object.values(roles).every(({ client }) => client === "claude"));
  assert.equal(alone.length, 1);
  assert.equal(loaded.at(-2).commands.repositories["octocat/shop"], "/code/shop");
  const [choice] = examples(guide("settings"), "json");
  assert.equal(validate(Loop, { project: "/shop", ...JSON.parse(choice) }), true);
});

test("the examples of a project's files are read as the guide says", async (t) => {
  const { repo, cleanup } = sandbox("guides");
  t.after(cleanup);
  const text = guide("connect");
  const [includes, checks, budgets, connection, trusted] = examples(text, "toml");
  const [map] = examples(guide("product"), "toml");
  const [stand] = examples(guide("stand"), "toml");
  const [actions] = examples(guide("stand"), "json");
  const [ci] = examples(text, "json");
  const shop = repo("shop", { files: { "engineering/platform.toml": map, "mise.toml": includes + budgets,
    "tasks.toml": 'lint = "true"\ntest = "true"\n' + checks + stand, "t3.json": actions } });
  const api = repo("shop-api", { files: { ".engineering-principles.toml": connection, "t3.json": ci } });
  for (const [path, name] of [[shop, "shop"], [api, "shop-api"]]) git(path, "remote", "set-url", "origin", `https://github.com/octocat/${name}.git`);
  const head = git(api, "rev-parse", "HEAD");
  assert.deepEqual((await membersAt(shop, "HEAD", { required: true })).members, { api: { path: api, repository: "octocat/shop-api" } });
  assert.equal(await connectedTo(api, head, shop), true);
  assert.deepEqual(await budgetsIn(shop, "HEAD"), { ci: 600, test: 30 });
  assert.deepEqual(await budgetsIn(api, "HEAD"), Object.fromEntries(table(text, "Variable", "Limit", "Default").map(([name, , value]) =>
    [name === "CI_BUDGET_SECONDS" ? "ci" : "test", Number(value)])));
  assert.deepEqual(namesIn(trusted, "example"), ["octocat"]);
  assert.equal((await scriptsIn(api, head))[0].command, "bun run test");
  const [setup] = examples(guide("product"), "json");
  const prepared = repo("prepared", { files: { "mise.toml": includes, "tasks.toml": checks, "t3.json": setup } });
  assert.deepEqual((await scriptsIn(prepared)).filter((s) => s.runOnWorktreeCreate).map((s) => s.command), ["mise run setup"]);
  assert.equal((await scriptsIn(shop, "HEAD")).find((s) => s.name === "ci").task, "check");
  assert.deepEqual(table(guide("stand"), "Script", "Task").map(([name]) => name).sort(), (await scriptsIn(shop)).map(({ name }) => name).filter((name) => name !== "ci").sort());
});

test("each input table lists the fields its workflow takes, the ones other workflows set apart, and the limits as they are", () => {
  for (const [name, payload] of [["review-loop", Loop], ["epic", Epic], ["program", Program]]) {
    const text = guide(name);
    const rows = table(text, "Field", "Default", "Value");
    const own = rows.map(([field]) => field);
    const internal = fieldsOf(payload).filter((field) => !own.includes(field));
    assert.deepEqual(own.filter((field) => !fieldsOf(payload).includes(field)), [], name);
    const [, said] = /sets? ((?:`\w+`(?:, and |, | and )?)+)/.exec(text.slice(text.indexOf("## Input")));
    assert.deepEqual(internal.sort(), said.match(/(?<=`)\w+(?=`)/g).sort(), name);
    for (const [limit, value] of Object.entries(loopLimits())) assert.equal(rows.find(([field]) => field === limit)[1], String(value), `${name} ${limit}`);
  }
  const [begun] = examples(guide("epic"), "json");
  assert.equal(validate(Epic, { project: "/shop", begun: JSON.parse(begun) }), true);
});

test("the reference of the commands names what a comment can ask for, and what it can change", () => {
  const text = guide("commands");
  const known = Object.fromEntries(table(text, "Comment", "Effect").map(([comment]) => [comment, commandOf(comment)]));
  assert.deepEqual(known, {
    "/t3 program": { command: "program" }, "/t3 epic": { command: "epic" }, "/t3 stop": { command: "stop" }, "/t3 stop!": { command: "stop!" },
    "/t3 resume": { command: "resume" }, '/t3 resume {"reviews": 4}': { command: "resume", changes: { reviews: 4 } },
  });
  for (const example of examples(text, "text").filter((line) => line.startsWith("/t3"))) assert.equal(commandOf(example).command, "resume");
  const fields = Object.fromEntries(table(text, "Workflow", "Fields you can change").map(([workflow, names]) => [workflow, names.split(", ")]));
  for (const [workflow, input] of [["epic", EpicInput], ["program", ProgramInput]])
    assert.deepEqual([...fields[workflow], ...fields.Both].sort(), Object.keys(input.fields).sort(), workflow);
});

test("the first review loop example runs the shop test through the committed mise task", async (t) => {
  const { dir, cleanup } = sandbox("first");
  t.after(cleanup);
  const [create, configure, check, commit] = examples(guide("first-run"), "sh");
  const env = { HOME: dir, PATH: process.env.PATH, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
  execFileSync("sh", ["-ec", [create, configure, check, commit].join("\n")], { cwd: dir, env, timeout: 10000, stdio: "pipe" });
  const [gate] = await scriptsIn(`${dir}/shop`, "HEAD", true);
  assert.equal(gate.task, "check");
  assert.equal(git(`${dir}/shop`, "status", "--porcelain"), "");
});
