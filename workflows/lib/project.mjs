// Project checks shared by bootstrap (node project.mjs in the root) and the workflows.
// Read only. Never run a project's commands to validate its configuration.
import { execFile } from "node:child_process";
import { readFile, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

const object = (x) => x && typeof x === "object" && !Array.isArray(x);
const text = (x) => typeof x === "string" && x.trim().length > 0;
const parse = (source, file) => {
  const value = JSON.parse(source);
  if (!object(value)) throw new Error(`${file} must be a JSON object`);
  // JSON.parse silently drops earlier properties. In valid JSON only object keys precede a colon.
  const scopes = [];
  for (const [token, key] of source.matchAll(/("(?:[^"\\]|\\.)*")\s*:?|[{}]/g)) {
    if (token === "{") scopes.push(new Set());
    else if (token === "}") scopes.pop();
    else if (token.endsWith(":")) {
      const name = JSON.parse(key);
      if (scopes.at(-1).has(name)) throw new Error(`${file}: duplicate key "${name}"`);
      scopes.at(-1).add(name);
    }
  }
  return value;
};
const optional = (cause) => {
  if (cause.code !== "ENOENT") throw cause;
};
export const scriptsIn = async (cwd) => {
  const file = join(cwd, "t3.json");
  const source = await readFile(file, "utf8").catch(optional);
  if (source === undefined) return [];
  const { scripts = [] } = parse(source, file);
  if (!Array.isArray(scripts)) throw new Error(`${file}: scripts must be an array`);
  const names = new Set();
  for (const script of scripts) {
    if (!text(script?.name) || script.name.trim() !== script.name || !text(script.command))
      throw new Error(`${file}: each script needs a name and a nonblank command (${script?.name ?? "unnamed"})`);
    if (script.runOnWorktreeCreate !== undefined && typeof script.runOnWorktreeCreate !== "boolean")
      throw new Error(`${file}: runOnWorktreeCreate must be boolean`);
    if (script.runOnWorktreeCreate && ["ci", "ci-fix", "stack-up", "stack-down", "stack-build", "stack-e2e"].includes(script.name))
      throw new Error(`${file}: ${script.name} cannot run on worktree creation`);
    if (names.has(script.name)) throw new Error(`${file}: duplicate script ${script.name}`);
    names.add(script.name);
  }
  if (names.has("stack-up") !== names.has("stack-down"))
    throw new Error(`${file}: stack-up and stack-down must be defined together`);
  return scripts;
};

export const gateIn = async (cwd) => {
  const scripts = await scriptsIn(cwd);
  const command = (name) => scripts.find((s) => s.name === name)?.command;
  const ci = command("ci");
  if (!ci) throw new Error(`${cwd}/t3.json has no script named ci`);
  const fix = command("ci-fix");
  return { ci, ...(fix ? { fix } : {}) };
};

export const repoVariable = (name) => `EPIC_REPO_${name.toUpperCase().replaceAll("-", "_")}`;
const git = promisify(execFile);
export const projectMap = async (root, source) => {
  const { repos: entries, roadmap = "engineering/roadmap.md" } = source === undefined ? { repos: {} } : parse(source, "epic.json");
  if (!object(entries)) throw new Error("epic.json: repos must be an object keyed by repository name");
  if (source !== undefined && entries.root?.path !== ".")
    throw new Error('epic.json: the name "root" and the path "." go together, for the root repository itself');
  const repos = {};
  const folders = new Map();
  const variables = new Set();
  const roots = new Set();
  for (const [name, repo] of Object.entries(entries)) {
    if (name === "constructor" || !/^[a-z0-9][a-z0-9_-]*$/.test(name)) throw new Error(`epic.json: invalid repository name "${name}"`);
    const variable = repoVariable(name);
    if (variables.has(variable)) throw new Error(`epic.json: multiple repositories set ${variable}`);
    variables.add(variable);
    if (!text(repo?.path) || isAbsolute(repo.path)) throw new Error(`epic.json: ${name} needs a relative path`);
    if (Object.hasOwn(repo, "ci")) throw new Error(`epic.json: configure ${name}'s CI only in its t3.json`);
    const path = resolve(root, repo.path);
    const folder = basename(path);
    if (folders.has(folder))
      throw new Error(`epic.json: ${folders.get(folder)} and ${name} (${path}) share the worktree folder "${folder}"`);
    folders.set(folder, `${name} (${path})`);
    const { stdout } = await git("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: path });
    const [top, common] = stdout.trimEnd().split("\n");
    if (await realpath(path) !== top || roots.has(common)) throw new Error(`epic.json: ${path} must name a distinct Git root`);
    roots.add(common);
    repos[name] = { path, about: repo.about ?? "", ...(repo.coder ? { coder: repo.coder } : {}) };
  }
  return { repos, roadmap };
};

export const TOPICS = "engineering/system/rules";
export const topicsIn = async (root) => {
  const listed = await readdir(join(root, TOPICS)).catch(optional) ?? [];
  const topics = [];
  for (const name of listed.filter((n) => n.endsWith(".md")).sort()) {
    const file = `${TOPICS}/${name}`;
    const text = await readFile(join(root, file), "utf8");
    const when = /^When: (.*)$/m.exec(text)?.[1].trim();
    if (!when) throw new Error(`${file} has no line "When: <the tasks it binds>": no task could be given it`);
    topics.push({ name: name.slice(0, -3), file, when, text });
  }
  return topics;
};

export const checkProjects = async (root, places) => {
  for (const path of new Set([root, ...Object.values(places)])) await gateIn(path);
  return (await topicsIn(root)).map(({ name, file, when }) => ({ name, file, when }));
};

if (import.meta.main) {
  const root = process.cwd();
  const { repos } = await projectMap(root, await readFile(join(root, "epic.json"), "utf8").catch(optional));
  await checkProjects(root, Object.values(repos).map((r) => r.path));
}
