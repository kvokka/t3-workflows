// The prompts of a workflow: its Markdown files, the rules they share and the values a run puts into them.
import { readFile } from "node:fs/promises";
import { ownerLanguage } from "../settings/owner-language.mjs";

// `{{name}}` of a prompt becomes its value. A value is not read again, so a task may hold braces of its own.
export const fill = (prompt, values) =>
  prompt.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (values[name] == null) throw new Error(`the prompt names {{${name}}}, which the workflow does not give`);
    return String(values[name]);
  });
export const bullets = (lines) => lines.map((line) => `- ${line}`).join("\n");
export const numbered = (lines) => lines.map((line, i) => `${i + 1}. ${line}`).join("\n");
// The prompts of a workflow: the files `<name>.md` of its folder, read at the start of a run.
const PROMPTS = new URL("../../prompts/", import.meta.url);
export const readPrompts = (workflow, names) =>
  Effect.promise(async () => {
    const folder = new URL(`${workflow}/`, PROMPTS);
    const shared = {
      publication: "publication", reviewPolicy: "review", hintsPolicy: "hints", observations: "observations",
      spending: "spending", submission: "submission", taskSize: "task-size", questionFormat: "question",
      planFindings: "plan-findings", planHints: "plan-hints", milestoneStates: "milestone-states", ownerWords: "owner-words",
    };
    const loaded = {};
    return Object.fromEntries(await Promise.all(names.map(async (name) => {
      let prompt = await readFile(new URL(`${name}.md`, folder), "utf8");
      for (const key of [...Object.keys(shared), "ownerLanguage"]) { // a shared rule can name the language
        const slot = `{{${key}}}`;
        if (!prompt.includes(slot)) continue;
        loaded[key] ??= key in shared ? readFile(new URL(`shared/${shared[key]}.md`, PROMPTS), "utf8") : ownerLanguage(folder);
        const text = (await loaded[key]).trim();
        prompt = prompt.replaceAll(slot, () => text);
      }
      return [name, prompt];
    })));
  });
