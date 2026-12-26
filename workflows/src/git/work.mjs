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
const changesIn = (said) => [...said.matchAll(/:(\d+) (\d+) (\w+) (\w+) \w+\0([^\0]+)\0/g)]
  .map(([, was, is, old, blob, path]) => ({ path, before: { mode: was, blob: old }, after: { mode: is, blob } }));
const RAW = ["-r", "-z", "--raw", "--no-abbrev", "--no-renames"];
// The rows with which Git could have told of a path in this state, by the versions of its file.
function* rowsOf({ letters, staged, apart, path }, { before, deleted }, versions, there) {
  if (letters === "??") return yield* versions.map((folder) => ({ row: `? ${path}`, path, folder }));
  const same = ({ blob }) => Number(versions.some((version) => version.blob === blob)); // most renames change no text
  for (const head of letters[0] === "R" ? deleted.toSorted((a, b) => same(b) - same(a)) : [before])
    for (const index of staged ? [...versions, head] : [head])
      for (const folder of apart ? [...versions, head, { mode: NONE }, ...there] : staged ? [index] : versions) {
        const fields = `${letters} N... ${head.mode} ${index.mode} ${folder.mode} ${head.blob} ${index.blob}`;
        if (letters[0] !== "R") yield { row: `1 ${fields} ${path}`, path, folder };
        else for (let score = 100; score >= 50; score--) // how much of the file is the same, by the least of Git
          yield { row: `2 ${fields} R${score} ${path}`, path, from: head.path, folder };
      }
}
// Which of these parts of the uncommitted work at the commit `from` the commits up to `to` have. The text of the index and that of the folder count
// each on its own. A commit of one of them, of the mode, or of another edit lacks the rest. `now(path)`: what the folder has there,
// `{ mode, content }`.
export const committed = async (cwd, parts, from, to, now) => {
  const changes = changesIn(await bytesOf(cwd, ["diff-tree", ...RAW, from, to, "--"]));
  const changed = new Map(changes.map((change) => [change.path, change]));
  const deleted = changes.filter(({ after }) => after.mode === NONE).map(({ path, before }) => ({ path, ...before }));
  const some = parts.filter(({ path }) => changed.has(path));
  if (!some.length) return new Set();
  const log = changesIn(await bytesOf(cwd, ["--literal-pathspecs", "log", "--format=", "--no-show-signature", "--full-history", ...RAW, "--stdin"],
    { input: `${from}..${to}\n--\n${some.map(({ path }) => `${path}\n`).join("")}` }));
  const has = async (part) => {
    const { before, after } = changed.get(part.path);
    // Whoever settles a conflict writes another text. Nothing shows the state of a submodule, and a deletion has no work.
    if (/U|AA|DD/.test(part.letters) || [before.mode, after.mode].includes(SUBMODULE) || (part.gone && !part.apart)) return true;
    const known = new Map([after, ...log.filter(({ path }) => path === part.path).flatMap((change) => [change.after, change.before])]
      .filter(({ mode }) => ![NONE, SUBMODULE].includes(mode)).map((version) => [`${version.mode} ${version.blob}`, version]));
    const contents = new Map();
    const read = (version) => {
      const key = `${version.mode} ${version.blob}`;
      if (!contents.has(key)) contents.set(key, version.content ?? contentOf(cwd, part.path, version));
      return contents.get(key);
    };
    for (const { folder, ...said } of rowsOf(part, { before, deleted }, [...known.values()], part.apart ? [await now(part.path)] : []))
      if (keptAs(said, await read(folder)) === part.one) return true;
    return false;
  };
  const found = new Set();
  for (const part of some) if (await has(part)) found.add(part.one);
  return found;
};
