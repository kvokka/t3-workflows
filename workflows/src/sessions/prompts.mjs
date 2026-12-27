// The prompts of a workflow: its Markdown files and the rules they share, read at the start of a run.
import { readFile } from "node:fs/promises";

const PROMPTS = new URL("../../prompts/", import.meta.url);
// The shared rules by the slot a prompt names them in.
const SHARED = {
  publication: "publication", reviewPolicy: "review", hintsPolicy: "hints", observations: "observations",
  submission: "submission", taskSize: "task-size", questionFormat: "question", helpers: "helpers",
  planFindings: "plan-findings", planHints: "plan-hints", milestoneStates: "milestone-states", ownerWords: "owner-words",
};

// Git can write other ends of lines into the checkout of the workflows, and a run looks for whole lines in a brief.
const textOf = async (file) => (await readFile(new URL(file, PROMPTS), "utf8")).replaceAll("\r\n", "\n");
// The files `<name>.md` of the workflow's folder. `language` is what the owner reads; a shared rule can name it too.
export const readPrompts = (workflow, names, language) =>
  Effect.promise(async () => {
    const loaded = {};
    return Object.fromEntries(await Promise.all(names.map(async (name) => {
      let prompt = await textOf(`${workflow}/${name}.md`);
      for (const [key, file] of Object.entries(SHARED)) {
        const slot = `{{${key}}}`;
        if (!prompt.includes(slot)) continue;
        loaded[key] ??= textOf(`shared/${file}.md`);
        const text = (await loaded[key]).trim();
        prompt = prompt.replaceAll(slot, () => text);
      }
      return [name, prompt.replaceAll("{{ownerLanguage}}", () => language)];
    })));
  });
