// One uncommitted path as a run keeps it, and whether later commits have that work.
import { createHash } from "node:crypto";
import { bytesOf, textOf } from "./read.mjs";

const DIGEST = 16;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
// `row`: what Git says of the path. `content`: of its file. The digest of these comes first, then the two letters of Git for the index and the folder,
// and the path.
export const keptAs = ({ row, path }, content) => `${sha256(`${row}\0${content}`).slice(0, DIGEST)} ${row[0] === "?" ? "??" : row.slice(2, 4)} ${path}`;
// `staged`: the index has a change. `gone`: the folder has no file, or the index leaves it out. `apart`: the folder has another change than the
// index, or none.
export const partOf = (one) => {
  const letters = one.slice(DIGEST + 1, DIGEST + 3), [inIndex, inFolder] = letters;
  const staged = !/[.?]/.test(inIndex);
  return { one, letters, staged, gone: letters.includes("D"), apart: staged && inIndex !== "D" && inFolder !== ".", path: one.slice(DIGEST + 4) };
};

const NONE = "000000", LINK = "120000", SUBMODULE = "160000"; // modes of Git
export const executable = (mode) => mode & 0o111 ? "executable" : "file";
// The file as Git writes it into a checkout, and as the commit has it. A person can keep the second one beside a rule for other ends of lines.
const contentsOf = async (cwd, path, { mode, blob }) => {
  if (mode === NONE) return ["gone"];
  const bytes = await bytesOf(cwd, ["cat-file", "blob", blob]);
  if (mode === LINK) return [`link ${bytes}`];
  const written = await bytesOf(cwd, ["cat-file", "--filters", `--path=${textOf(path)}`, blob]);
  return [...new Set([written, bytes])].map((text) => `${executable(parseInt(mode, 8))} ${sha256(Buffer.from(text, "latin1"))}`);
};
// The changes of the commits from `from` to `to` to these paths, each with the version of the file on both sides. Git takes a path from its input by lines.
const changesIn = async (cwd, from, to, paths) => {
  const limits = paths.some((path) => path.includes("\n")) ? "" : `--\n${paths.map((path) => `${path}\n`).join("")}`;
  const said = await bytesOf(cwd, ["--literal-pathspecs", "log", "--format=", "--no-show-signature", "--full-history", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", "--stdin"],
    { input: `${from}..${to}\n${limits}` });
  return [...said.matchAll(/:(\d+) (\d+) (\w+) (\w+) \w+\0([^\0]+)\0/g)].map(([, was, is, old, blob, path]) => ({ path, versions: [{ mode: is, blob }, { mode: was, blob: old }] }));
};
const filesAt = async (cwd, commit) => {
  const files = new Map([...(await bytesOf(cwd, ["ls-tree", "-r", "-z", commit])).matchAll(/(\d+) \w+ (\w+)\t([^\0]+)\0/g)].map(([, mode, blob, path]) => [path, { mode, blob }]));
  return (path) => files.get(path) ?? { mode: NONE, blob: "0".repeat(commit.length) };
};
// The rows with which Git could have told of a path in this state, by the versions of its file: before the work, `before`, and in the folder now, `now`.
// `renamed`: files that went. The index can have one of them under this name.
function* rowsOf({ letters, staged, apart, path }, { before, now, renamed }, versions) {
  if (letters === "??") return yield* versions.map((folder) => ({ row: `? ${path}`, path, folder }));
  for (const index of staged ? [...versions, ...renamed] : [before])
    for (const folder of apart ? [now, ...versions, { mode: NONE }] : staged ? [index] : versions)
      yield { row: `1 ${letters} N... ${before.mode} ${index.mode} ${folder.mode} ${before.blob} ${index.blob} ${path}`, path, folder };
}
// Which of these parts of the uncommitted work at the commit `from` the commits up to `to` have, also where a later one of them took it back. Each comes
// with `rest`: whether the folder still has a text of its own, which Git then shows as the change of a committed file. The text of the index and
// that of the folder count each on its own. A commit of one of them, of the mode, or of another edit lacks the rest. `nowAt(path)`: what the folder
// has there, `{ mode, content }`.
export const committed = async (cwd, parts, from, to, nowAt) => {
  const found = new Map();
  if (!parts.length || from === to || !await bytesOf(cwd, ["cat-file", "-e", from]).then(() => true, () => false)) return found;
  const changes = await changesIn(cwd, from, to, parts.map(({ path }) => path));
  const [first, last] = [await filesAt(cwd, from), await filesAt(cwd, to)];
  const renamed = changes.filter(({ versions: [is] }) => is.mode === NONE).map(({ path }) => first(path)).filter(({ mode }) => mode !== NONE);
  for (const part of parts) {
    const { one, path, letters, gone, apart } = part;
    const its = changes.filter((change) => change.path === path);
    const before = first(path);
    if (!its.length && last(path).blob === before.blob) continue;
    const all = [last(path), ...its.flatMap(({ versions }) => versions), before];
    // Whoever resolves a conflict writes another text. Nothing shows the state of a submodule, and a deletion has no work. An earlier version of the
    // workflows kept a renamed file in another form.
    if (/U|AA|DD|[RC]/.test(letters) || all.some(({ mode }) => mode === SUBMODULE) || (gone && !apart)) {
      found.set(one, { rest: false });
      continue;
    }
    const versions = [...new Map(all.filter(({ mode }) => mode !== NONE).map((version) => [`${version.mode} ${version.blob}`, version])).values()];
    const now = apart ? await nowAt(path) : undefined;
    const contents = new Map();
    const read = async (version) => {
      if (version.content) return [version.content];
      if (!contents.has(version)) contents.set(version, await contentsOf(cwd, path, version));
      return contents.get(version);
    };
    for (const { folder, ...said } of rowsOf(part, { before, now, renamed }, versions))
      if ((await read(folder)).some((content) => keptAs(said, content) === one)) {
        found.set(one, { rest: folder === now });
        break;
      }
  }
  return found;
};
// The parts of the work that a stash has, in the form of `partOf`: `parents` are the commit below it, its index, and its new files, if any.
export const stashed = async (cwd, stash, [base, index, others]) => {
  const between = async (from, to) => new Map([...(await bytesOf(cwd, ["diff-tree", "-r", "-z", "--name-status", "--no-renames", from, to, "--"])).matchAll(/([A-Z])\0([^\0]+)\0/g)].map(([, letter, path]) => [path, letter]));
  const [inIndex, inFolder] = [await between(base, index), await between(index, stash)];
  const news = others ? (await bytesOf(cwd, ["ls-tree", "-r", "-z", "--name-only", others])).split("\0").filter(Boolean) : [];
  const digest = "0".repeat(DIGEST);
  return [...[...new Set([...inIndex.keys(), ...inFolder.keys()])].map((path) => `${digest} ${inIndex.get(path) ?? "."}${inFolder.get(path) ?? "."} ${path}`),
    ...news.map((path) => `${digest} ?? ${path}`)];
};
