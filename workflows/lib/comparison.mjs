// Coder evidence is separate from QA on a running stand. Only a reviewed pair can reach a PR.
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { runFiles } from "./run-files.mjs";

const S = Schema;
const fields = { base: S.String, head: S.String, description: S.String, format: S.Literals(["png", "txt"]) };
export const Proposal = S.Struct(fields);
export const Comparison = S.Struct({ ...fields, folder: S.String, before: S.String, after: S.String });
export const Published = S.Struct({ ...fields, sha: S.String });

export const folderFor = (run, round) => join(runFiles(run), "comparison", String(round));
const sha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const MARKS = ",.:!?…()+−–—'-";
const plain = new RegExp(`^[\\p{L}\\p{M}\\p{N} ${MARKS}]+$`, "u");
export const DESCRIPTION = `up to 180 characters: letters, digits, spaces and ${[...MARKS].join(" ")}`;
export const validPair = ({ base, head, description, format }) =>
  sha(base) && sha(head) && base !== head && ["txt", "png"].includes(format) &&
  typeof description === "string" && description.trim() && description.length <= 180 && plain.test(description);
export const validPublished = (pair) => pair && sha(pair.sha) && validPair(pair);

// A board answer or an epic rebuilding a neighbour can leave this repository untouched.
export const keepPair = (previous, current) =>
  current && previous?.comparison && previous.head === current.head && !current.comparison
    ? { ...current, comparison: previous.comparison } : current;

const sides = ["before", "after"];
// The loop's fix commits follow the commit the coder captured, so each head of the CI cycle is a tested one.
export const testedHeads = ({ head, previous }) => [head, ...previous.map((fix) => fix.head)];
export const inspectPair = (folder, pair, base, ...heads) => Effect.tryPromise({
  try: async () => {
    if (!validPair(pair) || pair.base !== base || !heads.includes(pair.head))
      throw new Error(`Use a plain public description and the tested revisions ${base} and ${heads[0]}.`);
    if (await realpath(folder) !== folder) throw new Error("Use the assigned comparison directory without symlinks.");
    const checked = { ...pair, folder };
    for (const side of sides) {
      const path = join(folder, `${side}.${pair.format}`);
      const stat = await lstat(path);
      if (!stat.isFile() || !stat.size || stat.size > 500 * 1024 || stat.nlink !== 1)
        throw new Error(`Expected a regular comparison file up to 500 KiB at ${path}`);
      const bytes = await readFile(path);
      if (pair.format === "png" ? bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a" :
        bytes.includes(0) || !Buffer.from(bytes.toString()).equals(bytes))
        throw new Error(`Unexpected comparison format at ${path}`);
      checked[side] = createHash("sha256").update(bytes).digest("hex");
      if (pair[side] && pair[side] !== checked[side]) throw new Error(`Comparison changed after submission at ${path}`);
    }
    return checked;
  },
  catch: (cause) => cause,
});

export const pairText = ({ base, head, description, format, folder, sha }, url) => {
  const prefix = url ? (format === "png" ? `${url.replace("https://github.com/", "https://raw.githubusercontent.com/")}/${sha}` :
    `${url}/blob/${sha}`) : folder;
  const link = (side, label) => `${format === "png" ? "!" : ""}[${label}](${prefix}/${side}.${format})`;
  return `**${description}**\n\nBefore \`${base}\`\n\n${link("before", "Before")}\n\nAfter \`${head}\`\n\n${link("after", "After")}`;
};
