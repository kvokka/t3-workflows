// The rules of the system that reach the sessions of an epic: the root's `engineering/system/`, as the skill project-bootstrap
// lays it out.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { topicsIn } from "./project.mjs";
import { bullets } from "./shell.mjs";

const S = Schema;

// The rules of the system, read in the root's worktree: the files that hold for every task, and the topics, each for the
// tasks its line `When:` names. A root may keep none.
const OVERVIEW = "engineering/system/overview.md";
const ALWAYS = ["engineering/system/rules.md", OVERVIEW];

export const SystemRules = S.Struct({
  always: S.Array(S.Struct({ file: S.String, text: S.String })),
  topics: S.Array(S.Struct({ name: S.String, file: S.String, when: S.String, text: S.String })),
});
const absent = (cause) => cause?.code === "ENOENT";
export const rulesOf = (root) =>
  Effect.tryPromise({
    try: async () => {
      const always = [];
      for (const file of ALWAYS)
        try {
          always.push({ file, text: await readFile(join(root, file), "utf8") });
        } catch (cause) {
          if (!absent(cause)) throw cause;
        }
      return { always, topics: await topicsIn(root) };
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });
// Even topics shown only by their When line bind the work. Only the overview is informational.
export const rulesStamp = ({ always, topics }) => {
  const files = [...always.filter((r) => r.file !== OVERVIEW), ...topics];
  return createHash("sha256").update(JSON.stringify(files.map(({ file, text }) => [file, text]))).digest("hex");
};

// The topics alone, for the plan, which names them and reads none of the text.
export const Topics = S.Array(S.Struct({ name: S.String, file: S.String, when: S.String }));
export const topicsOf = (root) => Effect.map(rulesOf(root), (r) => r.topics.map(({ name, file, when }) => ({ name, file, when })));
export const topicLines = (topics) => bullets(topics.map((t) => `\`${t.name}\` (\`${t.file}\`): ${t.when}`));
// What a session is told of the rules: the text of those it is given, and when each of the others applies.
export const rulesText = (rules, given, root) => {
  const rest = rules.topics.filter((t) => !given.includes(t.name));
  return (
    [
      ...[...rules.always, ...rules.topics.filter((t) => given.includes(t.name))].map(
        (r) => `<rules file="${r.file}">\n${r.text.trim()}\n</rules>`,
      ),
      rest.length > 0 &&
        `Not given to this task, each binding the work that comes under its line: read the file in \`${root}\` before such work.\n${topicLines(rest)}`,
    ]
      .filter(Boolean)
      .join("\n\n") || "(none: the root of the system keeps no shared rules)"
  );
};
