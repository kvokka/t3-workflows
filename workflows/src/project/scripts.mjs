// The commands a project gives the workflows, in the `scripts` of its t3.json. They are read as data and never run here.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isCommitted, optional, textAt } from "../git/read.mjs";
import { budgetsIn } from "./budgets.mjs";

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

// The scripts at `commit`, or of the working files. `compare` refuses a commit the working file differs from: a gate
// that only the working copy or an ignored file has would check something nobody committed.
export const scriptsIn = async (cwd, commit, compare = false) => {
  const file = commit ? `${cwd}@${commit}:t3.json` : join(cwd, "t3.json");
  const source = commit ? await textAt(cwd, commit, "t3.json") : await readFile(join(cwd, "t3.json"), "utf8").catch(optional);
  if (compare && !await isCommitted(cwd, commit, "t3.json")) throw Object.assign(new Error(`Working files differ from ${commit}: ${cwd}/t3.json`), { differs: source !== undefined });
  if (source === undefined) return [];
  const { scripts = [] } = parse(source, file);
  if (!Array.isArray(scripts)) throw new Error(`${file}: scripts must be an array`);
  const names = new Set();
  for (const script of scripts) {
    if (!text(script?.name) || script.name.trim() !== script.name || !text(script.command))
      throw new Error(`${file}: each script needs a name and a nonblank command (${script?.name ?? "unnamed"})`);
    if (script.runOnWorktreeCreate !== undefined && typeof script.runOnWorktreeCreate !== "boolean")
      throw new Error(`${file}: runOnWorktreeCreate must be boolean`);
    if (script.runOnWorktreeCreate && ["ci", "stack-up", "stack-down", "stack-build", "stack-e2e"].includes(script.name))
      throw new Error(`${file}: ${script.name} cannot run on worktree creation`);
    if (names.has(script.name)) throw new Error(`${file}: duplicate script ${script.name}`);
    names.add(script.name);
  }
  if (names.has("stack-up") !== names.has("stack-down"))
    throw new Error(`${file}: stack-up and stack-down must be defined together`);
  return scripts;
};

// The command of the full CI.
export const gateIn = async (cwd, commit, compare = false) => {
  const ci = (await scriptsIn(cwd, commit, compare)).find((s) => s.name === "ci")?.command;
  if (!ci) throw new Error(`${cwd}/t3.json has no script named ci`);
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
