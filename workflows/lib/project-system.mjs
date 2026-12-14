// The system rules and overview of the root, and the check of every project's rules and gate before a run sets up.
import { blob, gateIn, modesAt, optional } from "./project-map.mjs";
import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, join } from "node:path";

export const OVERVIEW = "engineering/system/overview.md";
const ALWAYS = ["engineering/system/rules.md", OVERVIEW];
export const TOPICS = "engineering/system/rules";

// Read the same file set from the checkout or from the selected tree. A symlink can
// otherwise point to the right text on one machine and disappear in the next checkout.
export const systemIn = async (root, commit, required = false) => {
  const dirs = ["engineering", "engineering/system", TOPICS];
  // Include each parent itself and descend only as far as the topic files.
  const files = commit ? await modesAt(root, commit, [...dirs, `${TOPICS}/`]) : new Map();
  if (commit) {
    for (const dir of dirs)
      if (files.has(dir) && files.get(dir) !== "040000") throw new Error(`${dir} must be a directory in ${root}`);
  } else {
    for (const dir of dirs) {
      const stat = await lstat(join(root, dir)).catch(optional);
      if (stat && !stat.isDirectory()) throw new Error(`${dir} must be a directory in ${root}`);
    }
    const names = await readdir(join(root, TOPICS)).catch(optional) ?? [];
    for (const file of [...ALWAYS, ...names.filter((name) => name.endsWith(".md")).map((name) => `${TOPICS}/${name}`)]) {
      const stat = await lstat(join(root, file)).catch(optional);
      if (stat) files.set(file, stat.isFile() ? "100644" : "other");
    }
  }
  const read = async (file) => {
    if (!files.get(file)?.startsWith("100")) throw new Error(`Commit ${file} as a regular file in ${root}`);
    return commit ? blob(root, commit, file) : readFile(join(root, file), "utf8");
  };
  const always = [];
  for (const file of ALWAYS) {
    if (!required && !files.has(file)) continue;
    const text = await read(file);
    if (required && !text.trim()) throw new Error(`${file} must not be empty`);
    always.push({ file, text });
  }
  const topics = [];
  for (const file of [...files.keys()].filter((f) => f === `${TOPICS}/${basename(f)}` && f.endsWith(".md")).sort()) {
    const text = await read(file);
    const when = /^When: (.*)$/m.exec(text)?.[1].trim();
    if (!when) throw new Error(`${file} has no line "When: <the tasks it binds>": no task could be given it`);
    topics.push({ name: file.slice(TOPICS.length + 1, -3), file, when, text });
  }
  return { always, topics };
};

export const checkedSystem = async (root, commit, required) => {
  const local = await systemIn(root, undefined, required);
  const selected = await systemIn(root, commit, required);
  const each = ({ always, topics }) => new Map([...always, ...topics].map(({ file, text }) => [file, text]));
  const left = each(local), right = each(selected);
  const changed = [...new Set([...left.keys(), ...right.keys()])].filter((file) => left.get(file) !== right.get(file));
  if (changed.length) throw new Error(`Working files differ from ${commit}: ${changed.join(", ")}`);
  return selected;
};

// Before setup read the selected commits alone. When checkouts are supplied, verify
// their working files against those same revisions, including ignored inputs.
export const checkProjects = async (projects, places, required = false) => {
  const { path, base } = projects.root;
  if (places && base) await checkedSystem(places.root, base, required);
  else await systemIn(places?.root ?? path, base, required);
  for (const [name, repo] of Object.entries(projects)) {
    try {
      await gateIn(places?.[name] ?? repo.path, repo.base, !!places && !!repo.base);
    } catch (cause) {
      throw new Error(`${name}${repo.base ? " at " + repo.base : ""}: ${cause.message}`);
    }
  }
};
