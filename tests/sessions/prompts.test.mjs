// The prompts of the workflows: the shared rules and the owner's language in them, and the slots they leave to a run.
import assert from "node:assert/strict";
import promises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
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

// A brief as a session gets it: the shared rules in their places and every slot filled, the given ones with their value.
const brief = (prompts, name, values = {}) => {
  const [folder, file] = name.split("/");
  const text = prompts[folder][file];
  return fill(text, { ...Object.fromEntries([...slots(text)].map((slot) => [slot, `(${slot})`])), ...values }).replace(/\s+/g, " ");
};
// The coder of a loop gets the task of a milestone, an epic, a stand's repair or end-to-end tests inside its own brief.
const TASKS = ["epic/repo-task", "program/task", "program/e2e", "program/e2e-red", "program/stand-red"];
const coders = (prompts) => [
  ...["The visitor list needs a colour.", ...TASKS.map((name) => brief(prompts, name))].map((task) => brief(prompts, "review-loop/coder", { task })),
  brief(prompts, "epic/seam"),
];

test("a choice that a rule reserves for the owner stays undone in every coder's and architect's brief, and a summary gives it as open", async () => {
  const prompts = Object.fromEntries(await all("English"));
  for (const text of [...coders(prompts), ...["epic/architect", "program/milestone"].map((name) => brief(prompts, name))]) {
    assert.match(text, /a law, a decision of the owner, or the \w+ (?:can reserve|reserves) a choice for the owner/i);
    assert.match(text, /leave it undone/);
  }
  // Undone also when the choice is easy to take back, and when nobody answered. Then the work goes on without it, or stops.
  const [loop] = coders(prompts);
  assert.match(loop, /can reserve a choice for the owner, also one that you could take back\. Until the owner approves such a choice, leave it undone/);
  assert.match(loop, /Finish all work that can go on without it\./);
  assert.match(loop, /If the work can't go on without it, return `blocked` with the question\. Otherwise list it as open under "For the owner" and finish with `done`\./);
  for (const text of [loop, ...["epic/architect", "program/milestone"].map((name) => brief(prompts, name))])
    assert.match(text, /leave it undone, even if they never answered a question about it/);
  for (const name of ["epic/summary", "review-loop/summary"])
    assert.match(brief(prompts, name), /The choices the agents left undone because a law, a decision of the owner, or the \w+ reserves them for the owner\. Present each as (?:an )?open/, name);
  assert.match(brief(prompts, "review-loop/reviewer"), /Such a choice blocks when the coder made it without the owner's approval\. It doesn't block when the coder left it undone/);
});

test("a coder makes a choice that no rule reserves and lists it, and its summary gives it as made", async () => {
  const prompts = Object.fromEntries(await all("English"));
  assert.match(coders(prompts)[0], /Make a choice yourself when no rule reserves it for the owner\. Take the option that costs least to take back\. List it under "For the owner" in your report/);
  for (const name of ["epic/summary", "review-loop/summary"])
    assert.match(brief(prompts, name), /The choices the agents made where the owner hadn't decided\. Present each as made/, name);
});

test("no sentence of any prompt lets an agent make a choice that a rule keeps for the owner", async () => {
  const kept = /reserve[sd]?\b|rule keeps|owner's word\b/;
  let found = 0;
  for (const [folder, prompts] of await all("English"))
    for (const name of Object.keys(prompts))
      for (const sentence of brief({ [folder]: prompts }, `${folder}/${name}`).split(/(?<=[.:?!]) /)) {
        if (!kept.test(sentence) || !/\bowner\b/.test(sentence)) continue;
        found++;
        assert.match(sentence, /\bundone\b|\bcan reserve\b|\bno rule reserves\b|alone starts the milestone anew/, `${folder}/${name}`);
      }
  assert.ok(found > 9);
});

test("a slot without a value stops the brief, and a value is never read for slots", () => {
  assert.equal(fill("{{a}} {{a}}", { a: "{{b}}$&" }), "{{b}}$& {{b}}$&");
  assert.equal(fill("{{a}}", { a: "" }), "");
  for (const values of [{}, { a: undefined }, { a: null }]) assert.throws(() => fill("{{a}}", values), /\{\{a\}\}/);
});

test("a prompt has the same lines whichever ends Git gave its file", async (t) => {
  const plain = await readPrompts("review-loop", ["coder"], "English").run();
  const { readFile } = promises;
  t.after(() => { promises.readFile = readFile; syncBuiltinESMExports(); });
  promises.readFile = async (...args) => (await readFile(...args)).replaceAll("\n", "\r\n");
  syncBuiltinESMExports();
  assert.deepEqual(await readPrompts("review-loop", ["coder"], "English").run(), plain);
});
