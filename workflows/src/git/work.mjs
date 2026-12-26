// One uncommitted path as a run keeps it, and whether later commits have that work.
import { createHash } from "node:crypto";
import { bytesOf, textOf } from "./read.mjs";

const DIGEST = 16;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
// `row`: what Git says of the path. `from`: its old name. `content`: of its file. The digest of these comes first, then the two letters of Git for the
// index and the folder, and the path.
export const keptAs = ({ row, path, from }, content) =>
  `${sha256(`${row}\0${from === undefined ? "" : `${from}\0`}${content}`).slice(0, DIGEST)} ${row[0] === "?" ? "??" : row.slice(2, 4)} ${path}`;
// `staged`: the index has a change. `gone`: the folder has no file, or the index leaves it out. `apart`: the folder has another change than the
// index, or none.
export const partOf = (one) => {
  const letters = one.slice(DIGEST + 1, DIGEST + 3), [inIndex, inFolder] = letters;
  const staged = !/[.?]/.test(inIndex);
  return { one, letters, staged, gone: letters.includes("D"), apart: staged && inIndex !== "D" && inFolder !== ".", path: one.slice(DIGEST + 4) };
};

const NONE = "000000", LINK = "120000", SUBMODULE = "160000"; // modes of Git
export const executable = (mode) => mode & 0o111 ? "executable" : "file";
const contentOf = async (cwd, path, { mode, blob }) => {
  if (mode === NONE) return "gone";
  if (mode === LINK) return `link ${await bytesOf(cwd, ["cat-file", "blob", blob])}`;
  const bytes = await bytesOf(cwd, ["cat-file", "--filters", `--path=${textOf(path)}`, blob]);
  return `${executable(parseInt(mode, 8))} ${sha256(Buffer.from(bytes, "latin1"))}`;
};
// The changes of the commits from `from` to `to`, of these paths or of all.
const changesIn = async (cwd, from, to, paths) => {
  const said = await bytesOf(cwd, ["--literal-pathspecs", "log", "--format=", "--no-show-signature", "--full-history", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", "--stdin"],
    { input: `${from}..${to}\n${paths ? `--\n${paths.map((path) => `${path}\n`).join("")}` : ""}` });
  return [...said.matchAll(/:(\d+) (\d+) (\w+) (\w+) \w+\0([^\0]+)\0/g)].map(([, was, is, old, blob, path]) => ({ path, before: { mode: was, blob: old }, after: { mode: is, blob } }));
};
const filesAt = async (cwd, commit) => {
  const files = new Map([...(await bytesOf(cwd, ["ls-tree", "-r", "-z", commit])).matchAll(/(\d+) \w+ (\w+)\t([^\0]+)\0/g)].map(([, mode, blob, path]) => [path, { mode, blob }]));
  return (path) => files.get(path) ?? { mode: NONE, blob: "0".repeat(commit.length) };
};
// The rows with which Git could have told of a path in this state, by the versions of its file. `now`: what the folder has there.
function* rowsOf({ letters, staged, apart, path }, { before, deleted, now }, versions) {
  if (letters === "??") return yield* versions.map((folder) => ({ row: `? ${path}`, path, folder }));
  const same = ({ blob }) => Number(versions.some((version) => version.blob === blob)); // most renames change no text
  for (const head of letters[0] === "R" ? deleted.toSorted((a, b) => same(b) - same(a)) : [before])
    for (const index of staged ? [...versions, head] : [head])
      for (const folder of apart ? [now, ...versions, head, { mode: NONE }] : staged ? [index] : versions) {
        const fields = `${letters} N... ${head.mode} ${index.mode} ${folder.mode} ${head.blob} ${index.blob}`;
        if (letters[0] !== "R") yield { row: `1 ${fields} ${path}`, path, folder };
        else for (let score = 100; score >= 50; score--) // how much of the file is the same, by the least of Git
          yield { row: `2 ${fields} R${score} ${path}`, path, from: head.path, folder };
      }
}
// Which of these parts of the uncommitted work at the commit `from` the commits up to `to` have, also where a later one of them took it back. Each comes
// with `rest`: whether the folder still has a text of its own, which Git then shows as the change of a committed file. The text of the index and
// that of the folder count each on its own. A commit of one of them, of the mode, or of another edit lacks the rest. `nowAt(path)`: what the folder
// has there, `{ mode, content }`.
export const committed = async (cwd, parts, from, to, nowAt) => {
  const found = new Map();
  if (!parts.length || from === to) return found;
  const renamed = parts.some(({ letters }) => letters[0] === "R");
  const changes = await changesIn(cwd, from, to, renamed ? undefined : parts.map(({ path }) => path));
  const [first, last] = [await filesAt(cwd, from), await filesAt(cwd, to)];
  const deleted = [...new Set(changes.filter(({ after }) => after.mode === NONE).map(({ path }) => path))].map((path) => ({ path, ...first(path) })).filter(({ mode }) => mode !== NONE);
  for (const part of parts) {
    const { one, path, letters, gone, apart } = part;
    const its = changes.filter((change) => change.path === path);
    const before = first(path);
    if (!its.length && last(path).blob === before.blob) continue;
    const all = [before, last(path), ...its.flatMap((change) => [change.after, change.before])];
    // Whoever settles a conflict writes another text. Nothing shows the state of a submodule, and a deletion has no work.
    if (/U|AA|DD/.test(letters) || all.some(({ mode }) => mode === SUBMODULE) || (gone && !apart)) {
      found.set(one, { rest: false });
      continue;
    }
    const versions = [...new Map(all.filter(({ mode }) => mode !== NONE).map((version) => [`${version.mode} ${version.blob}`, version])).values()];
    const now = apart ? await nowAt(path) : undefined;
    const contents = new Map();
    const read = (version) => {
      const key = `${version.mode} ${version.blob}`;
      if (!contents.has(key)) contents.set(key, version.content ?? contentOf(cwd, path, version));
      return contents.get(key);
    };
    for (const { folder, ...said } of rowsOf(part, { before, deleted, now }, versions))
      if (keptAs(said, await read(folder)) === one) {
        found.set(one, { rest: folder === now });
        break;
      }
  }
  return found;
};
