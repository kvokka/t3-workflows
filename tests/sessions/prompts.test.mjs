// The prompts of the workflows: the shared rules and the owner's language in them, and the slots they leave to a run.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import "../support/runtime.mjs";

const { fill } = await import("../../workflows/src/engine/text.mjs");
const { readPrompts } = await import("../../workflows/src/sessions/prompts.mjs");

const HOME = new URL("../../workflows/", import.meta.url);
const source = (path) => readFileSync(new URL(path, HOME), "utf8");
const names = (folder) => readdirSync(new URL(`prompts/${folder}/`, HOME)).map((file) => file.replace(/\.md$/, ""));
const folders = readdirSync(new URL("prompts/", HOME)).filter((folder) => folder !== "shared");
const slots = (text) => new Set([...text.matchAll(/\{\{(\w+)\}\}/g)].map(([, name]) => name));
const all = (language) => Promise.all(folders.map(async (folder) => [folder, await readPrompts(folder, names(folder), language).run()]));

test("a shared rule stands in every prompt that names it, as its file has it", async () => {
  const rule = source("prompts/shared/review.md").trim();
  for (const [folder, prompts] of await all("English"))
    for (const [name, prompt] of Object.entries(prompts))
      assert.equal(prompt.split(rule).length, source(`prompts/${folder}/${name}.md`).split("{{reviewPolicy}}").length, `${folder}/${name}`);
  const { reviewer } = await readPrompts("review-loop", ["reviewer"], "English").run();
  assert.ok(reviewer.includes(rule));
});

test("the owner's language fills its slot in a prompt and inside a shared rule, as it is written", async () => {
  const language = "Dutch ($& {{task}})";
  // This sentence of the architect's prompt comes from the shared rule on questions alone.
  assert.ok(!source("prompts/epic/architect.md").includes("Write the question in"));
  const { architect } = await readPrompts("epic", ["architect"], language).run();
  assert.ok(architect.includes(`Write the question in ${language}:`));
  const own = names("review-loop").filter((name) => slots(source(`prompts/review-loop/${name}.md`)).has("ownerLanguage"));
  assert.ok(own.length);
  for (const [name, prompt] of Object.entries(await readPrompts("review-loop", own, language).run())) assert.ok(prompt.includes(language), name);
});

test("each field the owner reads is asked for in the owner's language", async () => {
  const fields = {
    "epic/architect": [/^- `decisions`, in Dutch:/m, /^Write the question in Dutch:/m],
    "epic/summary": [/Write the summary in Dutch,/],
    "program/milestone": [/^- `note`, for the owner, in Dutch,/m, /^- `decisions`, in Dutch:/m, /^Write the question in Dutch:/m],
    "program/qa": [/^- `report`, in Dutch,/m],
    "review-loop/coder": [/^Write the question in Dutch:/m],
    "review-loop/summary": [/Submit `summary`, once, in Dutch:/],
  };
  const prompts = Object.fromEntries((await all("Dutch")).flatMap(([folder, own]) => Object.entries(own).map(([name, prompt]) => [`${folder}/${name}`, prompt])));
  for (const [name, expected] of Object.entries(fields)) for (const field of expected) assert.match(prompts[name], field, name);
  assert.deepEqual(Object.keys(prompts).filter((name) => prompts[name].includes("Dutch")).sort(), Object.keys(fields));
});

test("no prompt names a shared rule that has no file, and every slot that is left is one a workflow fills", async () => {
  // The code that gives values to `fill`. The loader's own table is no such code.
  const files = readdirSync(HOME, { recursive: true }).filter((file) => /^(?:src\/.+|[\w-]+)\.mjs$/.test(file) && !file.endsWith("sessions/prompts.mjs"));
  const code = files.map(source).join("\n");
  for (const [folder, prompts] of await all("English"))
    for (const [name, prompt] of Object.entries(prompts))
      for (const slot of slots(prompt)) assert.match(code, new RegExp(`\\b${slot}\\b\\s*[:,}]`), `${folder}/${name} names {{${slot}}}`);
});

test("a slot without a value stops the brief, and a value is never read for slots", () => {
  assert.equal(fill("{{a}} {{a}}", { a: "{{b}}$&" }), "{{b}}$& {{b}}$&");
  assert.equal(fill("{{a}}", { a: "" }), "");
  for (const values of [{}, { a: undefined }, { a: null }]) assert.throws(() => fill("{{a}}", values), /\{\{a\}\}/);
});
