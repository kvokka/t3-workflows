// Read project commands as data. Only the locked CI, worktree and stand steps execute them.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseToml } from "../engine/toml.mjs";
import { isCommitted, optional, textAt } from "../git/read.mjs";
import { budgetsIn } from "./budgets.mjs";
import { checkMise } from "./programs.mjs";

const object = (x) => x && typeof x === "object" && !Array.isArray(x);
const text = (x) => typeof x === "string" && x.trim().length > 0;
const parse = (source, file) => {
  let value;
  try {
    value = JSON.parse(source);
  } catch (cause) {
    throw new Error(`${file}: ${cause.message}`, { cause });
  }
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

// Read the selected revision even when the main checkout is on another branch. Before execution,
// compare every input to discovery, including missing files that Git might ignore.
const sourceOf = async (cwd, commit, compare, name) => {
  const path = join(cwd, name);
  const source = commit ? await textAt(cwd, commit, name) : await readFile(path, "utf8").catch(optional);
  if (compare && !await isCommitted(cwd, commit, name))
    throw Object.assign(new Error(`Working files differ from ${commit}: ${path}`), { differs: source !== undefined });
  return { source, file: commit ? `${cwd}@${commit}:${name}` : path };
};

const actionsIn = ({ source, file }) => {
  if (source === undefined) return new Map();
  const { scripts = [] } = parse(source, file);
  if (!Array.isArray(scripts)) throw new Error(`${file}: scripts must be an array`);
  const actions = new Map();
  for (const script of scripts) {
    if (!text(script?.name) || script.name.trim() !== script.name || !text(script.command))
      throw new Error(`${file}: each script needs a name and a nonblank command (${script?.name ?? "unnamed"})`);
    if (script.runOnWorktreeCreate !== undefined && typeof script.runOnWorktreeCreate !== "boolean")
      throw new Error(`${file}: runOnWorktreeCreate must be boolean`);
    if (script.runOnWorktreeCreate && ["ci", "stack-up", "stack-down", "stack-build", "stack-e2e"].includes(script.name))
      throw new Error(`${file}: ${script.name} cannot run on worktree creation`);
    if (actions.has(script.name)) throw new Error(`${file}: duplicate script ${script.name}`);
    actions.set(script.name, script);
  }
  return actions;
};

// The names in Engineering Principles, standards/tasks.toml. A setup action still needs explicit consent.
const TASKS = { ci: "check", "stack-up": "stand:up", "stack-down": "stand:down" };
const paired = (names, up, down, file) => {
  if (names.has(up) !== names.has(down)) throw new Error(`${file}: ${up} and ${down} must be defined together`);
};

// mise accepts a task with only a description and returns success without running anything.
const runnable = (task) => {
  const commands = object(task) ? task.run : task;
  const steps = (value) => [value].flat().some((item) => text(item) || text(item?.task) || (Array.isArray(item) && text(item[0])));
  return steps(commands) || steps(task?.depends) || steps(task?.depends_post);
};
const tasksIn = async (read) => {
  const config = await read("mise.toml");
  if (config.source === undefined) return new Set();
  const { task_config, tasks = {} } = parseToml(config.source, config.file);
  const sources = [[config.file, tasks]];
  const includes = task_config?.includes ?? [];
  if (Array.isArray(includes) && includes.some((path) => path === "tasks.toml" || path === "./tasks.toml")) {
    const { source, file } = await read("tasks.toml");
    if (source === undefined) throw new Error(`${config.file}: task_config.includes needs ${file}`);
    sources.push([file, parseToml(source, file)]);
  }
  const found = new Set();
  for (const [file, definitions] of sources) for (const task of Object.values(TASKS)) {
    if (!Object.hasOwn(definitions, task)) continue;
    if (found.has(task)) throw new Error(`${file}: duplicate task ${task} in mise.toml and tasks.toml`);
    if (!runnable(definitions[task])) throw new Error(`${file}: ${task} needs a command or dependencies`);
    found.add(task);
  }
  paired(found, "stand:up", "stand:down", config.file);
  return found;
};

export const scriptsIn = async (cwd, commit, compare = false) => {
  const read = (name) => sourceOf(cwd, commit, compare, name);
  const [config, tasks] = await Promise.all([read("t3.json"), tasksIn(read)]);
  const actions = actionsIn(config);
  paired(actions, "stack-up", "stack-down", config.file);
  for (const [name, task] of Object.entries(TASKS)) {
    const action = actions.get(name);
    const alias = action?.command.trim() === `mise run ${task}`;
    if (!tasks.has(task)) {
      if (alias)
        throw new Error(`${config.file}: ${name} refers to a missing mise task ${task}. Commit it in tasks.toml and include it from mise.toml`);
      continue;
    }
    if (action && !alias)
      throw new Error(`${config.file}: ${name} conflicts with mise task ${task}. Move all its checks into the task and remove the duplicate action`);
    // Keep local overrides out of the gate. The stand retains the exit code of the task, including 75.
    const options = name === "ci" ? "--continue-on-error" : "--quiet";
    const command = `MISE_OVERRIDE_CONFIG_FILENAMES=mise.toml mise run ${options} ${task}`;
    actions.set(name, { name, command, task });
  }
  if (tasks.size) await checkMise();
  return [...actions.values()];
};

// The command of the full CI.
export const gateIn = async (cwd, commit, compare = false) => {
  const ci = (await scriptsIn(cwd, commit, compare)).find((s) => s.name === "ci")?.command;
  if (!ci) throw new Error(`${cwd} has no mise check task and ${cwd}/t3.json has no script named ci. Commit [check] in tasks.toml and include it from mise.toml`);
  return ci;
};
// Every project of a run has a gate and limits for it at the commit the run starts from.
export const checkGates = async (projects) => {
  for (const [name, { path, base }] of Object.entries(projects))
    await Promise.all([gateIn(path, base), budgetsIn(path, base)]).catch((cause) => {
      const { forPerson, advice } = cause;
      throw Object.assign(new Error(`${name} at ${base}: ${cause.message}`, { cause }), { ...(forPerson && { forPerson }), ...(advice && { advice }) });
    });
};
