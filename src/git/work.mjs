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
export const executable = (mode) => mode & 0o100 ? "executable" : "file"; // as Git sees it
// The file as Git writes it into a checkout, and as the commit has it. A person can keep the second one beside a rule for other ends of lines.
const contentsOf = async (cwd, path, { mode, blob }) => {
  if (mode === NONE) return ["gone"];
  const bytes = await bytesOf(cwd, ["cat-file", "blob", blob]);
  if (mode === LINK) return [`link ${bytes}`];
  const written = await bytesOf(cwd, ["cat-file", "--filters", `--path=${textOf(path)}`, blob]);
  return [...new Set([written, bytes])].map((text) => `${executable(parseInt(mode, 8))} ${sha256(Buffer.from(text, "latin1"))}`);
};
// The changes of the commits from `from` to `to` to these paths, each with the version of the file on both sides. Git reads its input by lines.
const changesIn = async (cwd, from, to, paths) => {
  const limits = paths.some((path) => /[\n\r]/.test(path)) ? "" : `--\n${paths.map((path) => `${path}\n`).join("")}`;
  const said = await bytesOf(cwd, ["--literal-pathspecs", "log", "--format=", "--no-show-signature", "--full-history", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", "--stdin"],
    { input: `${from}..${to}\n${limits}` });
  return [...said.matchAll(/:(\d+) (\d+) (\w+) (\w+) \w+\0([^\0]+)\0/g)].map(([, was, is, old, blob, path]) => ({ path, versions: [{ mode: is, blob }, { mode: was, blob: old }] }));
};
const filesAt = async (cwd, commit) => {
  const files = new Map([...(await bytesOf(cwd, ["ls-tree", "-r", "-z", commit])).matchAll(/(\d+) \w+ (\w+)\t([^\0]+)\0/g)].map(([, mode, blob, path]) => [path, { mode, blob }]));
  return (path) => files.get(path) ?? { mode: NONE, blob: "0".repeat(commit.length) };
};
// The rows with which Git could have told of a path in this state, by the version of its file before the work, by all that there are, and by that in the
// folder, `now`.
function* rowsOf({ letters, staged, apart, path }, before, versions, now) {
  if (letters === "??") return yield* [...(now ? [now] : []), ...versions].map((folder) => ({ row: `? ${path}`, path, folder }));
  const inFolder = [...(now ? [now] : []), ...versions];
  for (const index of staged ? [...versions, ...(now?.blob ? [now] : [])] : [before])
    for (const folder of apart ? [...inFolder, { mode: NONE }] : staged ? [index] : inFolder)
      yield { row: `1 ${letters} N... ${before.mode} ${index.mode} ${folder.mode} ${before.blob} ${index.blob} ${path}`, path, folder };
}
const versionsOf = (all) => [...new Map(all.filter(({ mode }) => mode !== NONE).map((version) => [`${version.mode} ${version.blob}`, version])).values()];
// Which of these parts of the uncommitted work at the commit `from` the commits up to `to` or these stashes have, also where a later commit took it back.
// Each comes with `rest`: whether the folder still has a text of its own, which Git then shows as the change of a committed file. The text of the
// index and that of the folder count each on its own, and a person can have moved one to the place of the other. A commit of one of them, of the mode,
// or of another edit lacks the rest. `nowAt(path)`: what the folder has there, `{ mode, blob, content }`, in the checkout of the work. `stashes`: each a
// `commit` with its `parents`: the commit below it, its index, and its new files, if any.
export const keptWork = async (cwd, parts, from, to, { nowAt, stashes = [] }) => {
  const found = new Map();
  if (!parts.length || !await bytesOf(cwd, ["cat-file", "-e", from]).then(() => true, () => false)) return found;
  const changes = await changesIn(cwd, from, to, parts.map(({ path }) => path));
  const [first, last] = [await filesAt(cwd, from), await filesAt(cwd, to)];
  const stashed = await Promise.all(stashes.map(({ commit, parents: [, index, news] }) => Promise.all([index, commit, news].filter(Boolean).map((one) => filesAt(cwd, one)))));
  const index = new Map(!nowAt ? [] : [...(await bytesOf(cwd, ["ls-files", "--stage", "-z"])).matchAll(/(\d+) (\w+) \d\t([^\0]+)\0/g)].map(([, mode, blob, path]) => [path, { mode, blob }]));
  // The index can have the text of a file that went under another name.
  const renamed = versionsOf(changes.filter(({ versions: [is] }) => is.mode === NONE).map(({ path }) => first(path)));
  for (const part of parts) {
    const { one, path, letters, gone, apart } = part;
    const its = changes.filter((change) => change.path === path);
    const before = first(path);
    const same = ({ mode, blob }) => mode === before.mode && blob === before.blob;
    const kept = stashed.map(([index, folder, news]) => ({ index: index(path), folder: [folder, news].map((at) => at?.(path)).find((version) => version && version.mode !== NONE) ?? { mode: NONE, blob: before.blob } }));
    const untouched = !its.length && same(last(path)) && kept.every(({ index, folder }) => same(index) && same(folder));
    const committed = [last(path), ...its.flatMap(({ versions }) => versions), before];
    // Whoever resolves a conflict writes another text. Nothing shows the state of a submodule, and a deletion has no work. An earlier version of the
    // workflows kept a renamed file in another form.
    if (/U|AA|DD|[RC]/.test(letters) || committed.some(({ mode }) => mode === SUBMODULE) || (gone && !apart)) {
      // The index only meant to have a file that no commit has and that had gone by then, so there was none.
      if (!untouched || (letters === ".D" && before.mode === NONE)) found.set(one, { rest: false });
      continue;
    }
    if (untouched && !nowAt) continue;
    const now = await nowAt?.(path);
    const contents = new Map();
    const read = async (version) => {
      if (version.content) return [version.content];
      const key = `${version.mode} ${version.blob}`;
      if (!contents.has(key)) contents.set(key, await contentsOf(cwd, path, version));
      return contents.get(key);
    };
    const versions = versionsOf([...committed, ...renamed, ...kept.flatMap(({ index, folder }) => [index, folder]), ...(index.has(path) ? [index.get(path)] : [])]);
    for (const { folder, ...said } of rowsOf(part, before, versions, now))
      if ((await read(folder)).some((content) => keptAs(said, content) === one)) {
        found.set(one, { rest: apart && !!now && folder === now });
        break;
      }
  }
  return found;
};
