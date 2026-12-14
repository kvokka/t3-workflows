// The prompts of a workflow: its Markdown files, the rules they share and the values a run puts into them.
import { readFile } from "node:fs/promises";

// `{{name}}` of a prompt becomes its value. A value is not read again, so a task may hold braces of its own.
export const fill = (prompt, values) =>
  prompt.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (values[name] == null) throw new Error(`the prompt names {{${name}}}, which the workflow does not give`);
    return String(values[name]);
  });
export const bullets = (lines) => lines.map((line) => `- ${line}`).join("\n");
export const numbered = (lines) => lines.map((line, i) => `${i + 1}. ${line}`).join("\n");
// The prompts of a workflow: the files `<name>.md` of its folder, read at the start of a run.
export const readPrompts = (folder, names) =>
  Effect.promise(async () => {
    const shared = {
      publication: "publication", reviewPolicy: "review", hintsPolicy: "hints", observations: "observations",
      spending: "spending", submission: "submission", taskSize: "task-size", questionFormat: "question",
      planFindings: "plan-findings", planHints: "plan-hints", milestoneStates: "milestone-states", ownerWords: "owner-words",
    };
    const loaded = {};
    return Object.fromEntries(await Promise.all(names.map(async (name) => {
      let prompt = await readFile(new URL(`${name}.md`, folder), "utf8");
      for (const [key, file] of Object.entries(shared)) {
        const slot = `{{${key}}}`;
        if (!prompt.includes(slot)) continue;
        loaded[key] ??= readFile(new URL(`./${file}.md`, import.meta.url), "utf8");
        const text = (await loaded[key]).trim();
        prompt = prompt.replaceAll(slot, () => text);
      }
      return [name, prompt];
    })));
  });
