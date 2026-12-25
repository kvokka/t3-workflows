// The guides against the code: their reference tables name what the code takes, and their examples go through the code
// that reads such a file or input.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { GATE, sandbox } from "../support/repos.mjs";
import { git, validate } from "../support/runtime.mjs";

const { commandOf } = await import("../../workflows/src/commands/commands.mjs");
const { EpicInput, Payload: Epic } = await import("../../workflows/src/epic/schema.mjs");
const { Payload: Loop } = await import("../../workflows/src/loop/schemas.mjs");
const { Payload: Program, ProgramInput } = await import("../../workflows/src/program/keys.mjs");
const { budgetsIn } = await import("../../workflows/src/project/budgets.mjs");
const { membersAt } = await import("../../workflows/src/project/platform.mjs");
const { connectedTo } = await import("../../workflows/src/project/principles.mjs");
const { scriptsIn } = await import("../../workflows/src/project/scripts.mjs");
const { loopLimits } = await import("../../workflows/src/runs/results.mjs");
const { KEYS, settingsFrom } = await import("../../workflows/src/settings/file.mjs");
const { CLIENTS, ROLES } = await import("../../workflows/src/settings/roles.mjs");
const { namesIn } = await import("../../workflows/src/settings/trusted-users.mjs");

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
  for (const effort of CLIENTS.codex.efforts) assert.ok(values.effort.includes(effort), effort);
});

test("each settings example loads, and the one for a single client uses no other", () => {
  const files = [...examples(guide("settings"), "toml"), ...examples(guide("commands"), "toml")];
  assert.equal(files.length, 4);
  const loaded = files.map(settings);
  const alone = loaded.filter(({ roles }) => Object.values(roles).every(({ client }) => client === "claude"));
  assert.equal(alone.length, 1);
  assert.equal(loaded.at(-1).commands.repositories["octocat/shop"], "/code/shop");
  const [choice] = examples(guide("settings"), "json");
  assert.equal(validate(Loop, { project: "/shop", ...JSON.parse(choice) }), true);
});

test("the examples of a project's files are read as the guide says", async (t) => {
  const { repo, cleanup } = sandbox("guides");
  t.after(cleanup);
  const text = guide("connect");
  const [budgets, map, connection, trusted] = examples(text, "toml");
  const shop = repo("shop", { files: { "engineering/platform.toml": map, "mise.toml": budgets } });
  const api = repo("shop-api", { files: { ".engineering-principles.toml": connection, "t3.json": GATE } });
  for (const [path, name] of [[shop, "shop"], [api, "shop-api"]]) git(path, "remote", "set-url", "origin", `https://github.com/octocat/${name}.git`);
  const head = git(api, "rev-parse", "HEAD");
  assert.deepEqual((await membersAt(shop, "HEAD", { required: true })).members, { api: { path: api, repository: "octocat/shop-api" } });
  assert.equal(await connectedTo(api, head, shop), true);
  assert.deepEqual(await budgetsIn(shop), { ci: 600, test: 30 });
  assert.deepEqual(await budgetsIn(api), Object.fromEntries(table(text, "Variable", "Limit", "Default").map(([name, , value]) =>
    [name === "CI_BUDGET_SECONDS" ? "ci" : "test", Number(value)])));
  assert.deepEqual(namesIn(trusted, "example"), ["octocat"]);
  const scripts = ["connect", "first-run", "stand"].flatMap((name) => examples(guide(name), "json"));
  assert.equal(scripts.length, 4);
  for (const source of scripts) {
    mkdirSync(dirname(join(shop, "t3.json")), { recursive: true });
    writeFileSync(join(shop, "t3.json"), source);
    assert.ok((await scriptsIn(shop)).some(({ name }) => name === "ci"));
  }
  assert.deepEqual(table(guide("stand"), "Script", "Task").map(([name]) => name).sort(), (await scriptsIn(shop)).map(({ name }) => name).filter((name) => name !== "ci").sort());
});

test("each input table lists the fields its workflow takes, the ones other workflows set apart, and the limits as they are", () => {
  for (const [name, payload] of [["review-loop", Loop], ["epic", Epic], ["program", Program]]) {
    const text = guide(name);
    const rows = table(text, "Field", "Default", "Value");
    const own = rows.map(([field]) => field);
    const internal = fieldsOf(payload).filter((field) => !own.includes(field));
    assert.deepEqual(own.filter((field) => !fieldsOf(payload).includes(field)), [], name);
    const [, said] = /sets? ((?:`\w+`(?: and )?)+)/.exec(text.slice(text.indexOf("## Input")));
    assert.deepEqual(internal.sort(), said.replaceAll("`", "").split(" and ").sort(), name);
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
