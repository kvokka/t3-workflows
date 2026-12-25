// The settings file of the person who runs the workflows. Every key is optional, and without the file the defaults hold.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parse } from "smol-toml";
import { CLIENTS, roleErrors, ROLES } from "./roles.mjs";

const table = (x) => typeof x === "object" && x !== null && !Array.isArray(x) && !(x instanceof Date);
const text = (x) => typeof x === "string" && x.trim().length > 0;

export const configHome = () => {
  const set = process.env.XDG_CONFIG_HOME;
  return set && isAbsolute(set) ? set : join(homedir(), ".config");
};
export const settingsPath = () => join(configHome(), "t3-workflows", "settings.toml");
// `~` is the home directory. A relative path starts at the directory of the file that names it.
const pathFrom = (folder, value) => value === "~" || value.startsWith("~/") ? join(homedir(), value.slice(1)) : resolve(folder, value);

// The keys of each group. A key outside its group is refused with the place it belongs to.
export const KEYS = {
  owner: ["language", "t3_url"],
  instances: Object.keys(CLIENTS),
  roles: Object.keys(ROLES),
  commands: ["identity", "repositories"],
};
const misplaced = (key, path = key) => {
  const group = Object.keys(KEYS).find((name) => KEYS[name].includes(key));
  return group ? `${path} belongs to ${group}: write it as ${group}.${key}` : `unknown key ${path}`;
};

// A run appends its own path and query to the address. What a URL parser repairs is taken as repaired, such as `http:/t3`.
const addressOf = (value) => {
  if (!text(value) || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  const plain = /^https?:$/.test(url.protocol) && !url.username && !url.password && !/[?#]/.test(url.href);
  return plain ? url.href : undefined;
};

// The roles over `base`, changed by `chosen`: what a settings file or a run's input says of them.
export const chooseRoles = (base, chosen = {}) => {
  const errors = [];
  const roles = { ...base };
  for (const [role, value] of Object.entries(chosen)) {
    const key = `roles.${role}`;
    if (!Object.hasOwn(ROLES, role)) errors.push(misplaced(role, key));
    else if (!table(value)) errors.push(`${key} must be a table with client, model or effort`);
    else {
      const unknown = Object.keys(value).filter((name) => !["client", "model", "effort"].includes(name));
      errors.push(...unknown.map((name) => misplaced(name, `${key}.${name}`)));
      roles[role] = { ...base[role], ...value };
      errors.push(...roleErrors(key, roles[role]));
    }
  }
  return { roles, errors };
};

export const settingsFrom = (source, file) => {
  let data;
  try {
    data = parse(source);
  } catch (cause) {
    throw new Error(`${file} does not parse as TOML: ${cause.message.split("\n")[0]}`, { cause });
  }
  const errors = [];
  for (const [group, value] of Object.entries(data)) {
    if (!Object.hasOwn(KEYS, group)) errors.push(misplaced(group));
    else if (!table(value)) errors.push(`${group} must be a table`);
    else if (group !== "roles")
      errors.push(...Object.keys(value).filter((key) => !KEYS[group].includes(key)).map((key) => misplaced(key, `${group}.${key}`)));
  }
  const group = (name) => table(data[name]) ? data[name] : {};
  const { language = "English", t3_url: address = null } = group("owner");
  if (!text(language)) errors.push("owner.language must name a language");
  const url = address === null ? null : addressOf(address);
  if (url === undefined) errors.push("owner.t3_url must be an http or https address with a host, without a user name, a password, a query or a fragment");
  const instances = Object.fromEntries(Object.entries(CLIENTS).map(([client, { instance }]) => [client, group("instances")[client] ?? instance]));
  for (const [client, id] of Object.entries(instances)) if (!text(id)) errors.push(`instances.${client} must name a provider instance of T3`);
  const chosen = chooseRoles(ROLES, group("roles"));
  errors.push(...chosen.errors);
  const { identity = null, repositories = {} } = group("commands");
  if (identity !== null && !text(identity)) errors.push("commands.identity must be the path of an SSH key");
  if (!table(repositories)) errors.push("commands.repositories must be a table of owner/repository = path");
  const named = new Set(); // GitHub's names ignore case
  for (const [name, path] of Object.entries(table(repositories) ? repositories : {})) {
    if (named.has(name.toLowerCase())) errors.push(`commands.repositories."${name}" is given twice`);
    named.add(name.toLowerCase());
    if (!/^[\w.-]+\/[\w.-]+$/.test(name)) errors.push(`commands.repositories."${name}" must be named owner/repository`);
    if (!text(path)) errors.push(`commands.repositories."${name}" must be the path of its checkout`);
  }
  if (errors.length) throw new Error(`Settings in ${file}: ${errors.join("; ")}.`);
  const folder = dirname(file);
  return {
    language, url, instances, roles: chosen.roles,
    commands: {
      identity: identity && pathFrom(folder, identity),
      repositories: Object.fromEntries(Object.entries(repositories).map(([name, path]) => [name.toLowerCase(), pathFrom(folder, path)])),
    },
  };
};

export const loadSettings = async () => {
  const file = settingsPath();
  const source = await readFile(file, "utf8").catch((cause) => {
    if (cause.code !== "ENOENT") throw new Error(`Cannot read the settings in ${file}: ${cause.code}`, { cause });
    return "";
  });
  return settingsFrom(source, file);
};
