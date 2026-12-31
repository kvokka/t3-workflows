// Read project commands as data. Only the locked CI, worktree and stand steps execute them.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseToml } from "../engine/toml.mjs";
import { isCommitted, optional, textAt } from "../git/read.mjs";
import { budgetsIn } from "./budgets.mjs";
import { checkMise } from "./programs.mjs";

const object = (x) => x && typeof x === "object" && !Array.isArray(x);
const text = (x) => typeof x === "string" && x.trim().length > 0;
// Read the selected revision even when the main checkout is on another branch. Before execution,
// compare every input to discovery, including missing files that Git might ignore.
const sourceOf = async (cwd, commit, compare, name) => {
  const path = join(cwd, name);
  const source = commit ? await textAt(cwd, commit, name) : await readFile(path, "utf8").catch(optional);
  if (compare && !await isCommitted(cwd, commit, name))
    throw Object.assign(new Error(`Working files differ from ${commit}: ${path}`), { differs: source !== undefined });
  return { source, file: commit ? `${cwd}@${commit}:${name}` : path };
};

// The project's entry points in Engineering Principles, standards/tasks.toml.
// Keep developer overrides out of the gate, and pass test names as arguments even if one looks like a mise option.
const mise = "MISE_OVERRIDE_CONFIG_FILENAMES=mise.toml mise run";
export const E2E_COMMAND = `${mise} --quiet stand:e2e --`;
const TASKS = {
  check: `${mise} --continue-on-error check`,
  "worktree:setup": `${mise} --quiet worktree:setup`,
  "stand:build": `${mise} --quiet stand:build`,
  "stand:up": `${mise} --quiet stand:up`,
  "stand:e2e": E2E_COMMAND,
  "stand:down": `${mise} --quiet stand:down`,
};

// mise accepts a task with only a description and returns success without running anything.
const runnable = (task) => {
  const commands = object(task) ? task.run : task;
  const steps = (value) => [value].flat().some((item) => text(item) || text(item?.task) || (Array.isArray(item) && text(item[0])));
  return steps(commands) || steps(task?.depends) || steps(task?.depends_post);
};
export const scriptsIn = async (cwd, commit, compare = false) => {
  const read = (name) => sourceOf(cwd, commit, compare, name);
  const config = await read("mise.toml");
  if (config.source === undefined) return {};
  const { task_config, tasks = {} } = parseToml(config.source, config.file);
  const sources = [[config.file, tasks]];
  const includes = task_config?.includes ?? [];
  if (Array.isArray(includes) && includes.some((path) => path === "tasks.toml" || path === "./tasks.toml")) {
    const { source, file } = await read("tasks.toml");
    if (source === undefined) throw new Error(`${config.file}: task_config.includes needs ${file}`);
    sources.push([file, parseToml(source, file)]);
  }
  const found = {};
  for (const [file, definitions] of sources) for (const [task, command] of Object.entries(TASKS)) {
    if (!Object.hasOwn(definitions, task)) continue;
    if (found[task]) throw new Error(`${file}: duplicate task ${task} in mise.toml and tasks.toml`);
    if (!runnable(definitions[task])) throw new Error(`${file}: ${task} needs a command or dependencies`);
    found[task] = command;
  }
  if (!!found["stand:up"] !== !!found["stand:down"])
    throw new Error(`${config.file}: stand:up and stand:down must be defined together`);
  if (Object.keys(found).length) await checkMise();
  return found;
};

export const gateIn = async (cwd, commit, compare = false) => {
  const { check } = await scriptsIn(cwd, commit, compare);
  if (!check) throw new Error(`${cwd} has no mise check task. Commit [check] in tasks.toml and include it from mise.toml`);
  return check;
};
// Every project of a run has a gate and limits for it at the commit the run starts from.
export const checkGates = async (projects) => {
  for (const [name, { path, base }] of Object.entries(projects))
    await Promise.all([gateIn(path, base), budgetsIn(path, base)]).catch((cause) => {
      const { forPerson, advice } = cause;
      throw Object.assign(new Error(`${name} at ${base}: ${cause.message}`, { cause }), { ...(forPerson && { forPerson }), ...(advice && { advice }) });
    });
};
