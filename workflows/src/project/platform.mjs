// The repositories of one product: the platform repository names its members in `engineering/platform.toml`, the map of
// Engineering Principles (docs/platform-laws.md and docs/platform-revisions.md there). A run works in the local copies.
import { realpath } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { parse } from "smol-toml";
import { commitOf, commonDir, git, regularPath, textAt } from "../git/read.mjs";

export const PLATFORM = "platform"; // the name of the platform repository among its members, and of a single one
export const MAP = "engineering/platform.toml";

// The short name of a repository in the map, which also goes into Git refs and the records on GitHub.
export const MEMBER = /^[a-z0-9][a-z0-9_-]*$/i;

// The variable a stand finds a repository in.
export const repoVariable = (name) => `STAND_REPO_${name.toUpperCase().replaceAll("-", "_")}`;

// `owner/repository` of an address or a path: the last two parts.
export const nameOf = (origin) => origin.trim().replace(/\.git\/?$/, "").split(/[/:]/).filter(Boolean).slice(-2).join("/");
export const addressOf = async (path) => (await git(path, ["remote", "get-url", "origin"], 2))?.trim() ?? "";
export const originOf = async (path) => nameOf(await addressOf(path));
// The host of an address, `ssh://git@host/path` as well as `git@host:path`; undefined for a folder.
export const hostIn = (address) => /^(?:\w+:\/\/)?(?:[^/@]+@)?([^/:.][^/:]*)[:/]/.exec(address)?.[1].toLowerCase();
// The repository at `address` for `gh`, as its variable GH_REPO takes it.
export const ghRepoAt = (address) =>
  [undefined, "github.com", "ssh.github.com"].includes(hostIn(address)) ? nameOf(address) : `${hostIn(address)}/${nameOf(address)}`;
// The same for the checkout `path`: that of its origin, whichever `gh` would choose.
export const ghRepoOf = async (path) => {
  const address = await addressOf(path);
  if (!address) throw new Error(`${path} has no remote named origin`);
  return ghRepoAt(address);
};

// Fails unless a push to the origin of `path` goes to the repository that a run reads there and opens its pull request in. Git can take other addresses for
// a push. A host can have another name there, by the settings of SSH.
export const checkPushAddress = async (path) => {
  const home = await originOf(path);
  const addresses = (await git(path, ["remote", "get-url", "--push", "--all", "origin"], 2))?.split("\n").filter(Boolean) ?? [];
  const other = addresses.map(nameOf).find((name) => name.toLowerCase() !== home.toLowerCase());
  if (other) throw Object.assign(new Error(`A push from ${path} to its origin goes to ${other}, and its pull request belongs to ${home}`),
    { advice: "Remove the setting remote.origin.pushurl there, or the pushInsteadOf that changes the address" });
};

// The map as the plugin takes it (hooks/lib/platform_config.py there), enforced here too: a run without the plugin would
// otherwise read a misspelled map as one that names nobody. A run asks for more, since it works in local copies and
// gives each of them a variable on a stand. `owner`: the platform's own `owner/repository`, "" when its origin names none.
const table = (value) => typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
const text = (value) => typeof value === "string" && value.trim() !== "";
const REPOSITORY = /^[a-z0-9-]+\/(?!\.\.?$)[\w.-]+$/i;
const mapIn = (source, owner) => {
  const refuse = (what, cause) => { throw new Error(`${MAP}${what}`, { cause }); };
  let map;
  try {
    map = parse(source);
  } catch (cause) {
    refuse(` does not parse: ${cause.message.split("\n")[0]}`, cause);
  }
  const unknown = Object.keys(map).filter((key) => !["repositoriesPath", "repositories"].includes(key));
  if (unknown.length) refuse(`: unknown key ${unknown.join(", ")}. The keys are repositoriesPath and the table [repositories]`);
  const { repositoriesPath: folder, repositories = {} } = map;
  if (folder !== undefined && (!text(folder) || /^[/~]|\0/.test(folder)))
    refuse(": repositoriesPath must be a path relative to engineering/, the same on every machine");
  if (!table(repositories)) refuse(": repositories must be a table, [repositories]");
  if (Object.hasOwn(repositories, "repositoriesPath")) refuse(": put repositoriesPath before the table [repositories]");
  const seen = new Set([PLATFORM]);
  const named = new Map([[owner.toLowerCase(), PLATFORM]]);
  const variables = new Set([repoVariable(PLATFORM)]);
  for (const [name, repository] of Object.entries(repositories)) {
    if (!MEMBER.test(name)) refuse(`: invalid repository name "${name}"`);
    if (seen.has(name.toLowerCase())) refuse(`: the name "${name}" is taken`);
    seen.add(name.toLowerCase());
    if (variables.has(repoVariable(name))) refuse(`: more than one repository sets ${repoVariable(name)}`);
    variables.add(repoVariable(name));
    if (typeof repository !== "string" || !REPOSITORY.test(repository)) refuse(`: ${name} must be named owner/repository on GitHub`);
    const twin = named.get(repository.toLowerCase());
    if (twin) refuse(`: ${twin} and ${name} are the same repository, ${repository}`);
    named.set(repository.toLowerCase(), name);
  }
  if (Object.keys(repositories).length && !folder) refuse(": set repositoriesPath to the folder with the local copies of the repositories");
  return { folder, repositories };
};

// The members with their checkouts, `{ name: { path, repository } }`, by the map at `base`; the platform is not among
// them. Paths start at the main checkout even when a different commit supplies the map.
export const membersAt = async (project, base = "HEAD", { required = false } = {}) => {
  const commit = await commitOf(project, base);
  const source = await regularPath(project, MAP, commit, "The map of the repositories") ? await textAt(project, commit, MAP) : undefined;
  if (required && source === undefined) throw new Error(`${project} has no ${MAP} at ${commit}: an epic needs the map of its repositories`);
  const { folder, repositories } = source === undefined ? { repositories: {} } : mapIn(source, await originOf(project));
  if (required && !Object.keys(repositories).length) throw new Error(`${MAP} names no repository. Use review-loop for a single one`);
  const members = {};
  // By a link to the platform, its neighbours are elsewhere.
  const root = await realpath(project);
  const taken = new Map([[await commonDir(project), PLATFORM], [basename(root), PLATFORM]]);
  for (const [name, repository] of Object.entries(repositories)) {
    const copy = resolve(root, "engineering", folder, basename(repository));
    const path = await realpath(copy).catch((cause) => {
      if (cause.code !== "ENOENT") throw cause;
      throw new Error(`${MAP}: ${name} has no local copy at ${copy}. Clone ${repository} there`, { cause });
    });
    const common = await commonDir(path);
    for (const key of [common, basename(path)]) {
      if (taken.has(key)) throw new Error(`${MAP}: ${name} and ${taken.get(key)} share the checkout or folder name ${path}`);
      taken.set(key, name);
    }
    const origin = await originOf(path);
    if (origin.toLowerCase() !== repository.toLowerCase())
      throw new Error(`${MAP}: ${path} is a copy of ${origin || "no repository on GitHub"}, not of ${repository}`);
    members[name] = { path, repository };
  }
  return { members, commit };
};

// Every repository of the product with the commit a run starts it from: `base` resolved in each.
export const projectsAt = async (project, base = "HEAD", options) => {
  const { members, commit } = await membersAt(project, base, options);
  const projects = { [PLATFORM]: { path: project, base: commit } };
  for (const [name, member] of Object.entries(members)) projects[name] = { ...member, base: await commitOf(member.path, base) };
  return projects;
};

// The laws every repository of the product shares, and the presets that hand them out.
export const lawsChanged = async (cwd, from, to) =>
  from !== to && !!await git(cwd, ["diff", "--name-only", from, to, "--", "engineering/laws", "engineering/platform-presets.toml", MAP]);
