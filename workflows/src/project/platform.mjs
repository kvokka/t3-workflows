// The repositories of one product: the platform repository names its members in `engineering/platform.toml`, the map of
// Engineering Principles (docs/platform-laws.md and docs/platform-revisions.md there). A run works in the local copies.
import { realpath } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { parse } from "smol-toml";
import { commitOf, commonDir, git, textAt } from "../git/read.mjs";

export const PLATFORM = "platform"; // the name of the platform repository among its members, and of a single one
export const MAP = "engineering/platform.toml";

// The short name of a repository in the map, which also goes into Git refs and the records on GitHub.
export const MEMBER = /^[a-z0-9][a-z0-9_-]*$/i;

// The variable a stand finds a repository in.
export const repoVariable = (name) => `STAND_REPO_${name.toUpperCase().replaceAll("-", "_")}`;

// `owner/repository` of an address or a path: the last two parts.
export const nameOf = (origin) => origin.trim().replace(/\.git\/?$/, "").split(/[/:]/).filter(Boolean).slice(-2).join("/");

// The members by their short names, `{ name: "owner/repository" }`, and the folder that holds their checkouts.
const mapIn = (source) => {
  let map;
  try {
    map = parse(source);
  } catch (cause) {
    throw new Error(`${MAP} does not parse: ${cause.message.split("\n")[0]}`, { cause });
  }
  const { repositoriesPath, repositories = {} } = map;
  const seen = new Set([PLATFORM]);
  const variables = new Set([repoVariable(PLATFORM)]);
  for (const [name, repository] of Object.entries(repositories)) {
    if (!MEMBER.test(name)) throw new Error(`${MAP}: invalid repository name "${name}"`);
    if (seen.has(name.toLowerCase())) throw new Error(`${MAP}: the name "${name}" is taken`);
    seen.add(name.toLowerCase());
    if (variables.has(repoVariable(name))) throw new Error(`${MAP}: more than one repository sets ${repoVariable(name)}`);
    variables.add(repoVariable(name));
    if (typeof repository !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repository))
      throw new Error(`${MAP}: ${name} must be named owner/repository on GitHub`);
  }
  if (Object.keys(repositories).length && (typeof repositoriesPath !== "string" || !repositoriesPath.trim()))
    throw new Error(`${MAP}: set repositoriesPath to the folder with the local copies of the repositories`);
  return { folder: repositoriesPath, repositories };
};

// The members with their checkouts, `{ name: { path, repository } }`, by the map at `base`; the platform is not among
// them. Paths start at the main checkout even when a different commit supplies the map.
export const membersAt = async (project, base = "HEAD", { required = false } = {}) => {
  const commit = await commitOf(project, base);
  const source = await textAt(project, commit, MAP);
  if (required && source === undefined) throw new Error(`${project} has no ${MAP} at ${commit}: an epic needs the map of its repositories`);
  const { folder, repositories } = source === undefined ? { repositories: {} } : mapIn(source);
  if (required && !Object.keys(repositories).length) throw new Error(`${MAP} names no repository. Use review-loop for a single one`);
  const members = {};
  const taken = new Map([[await commonDir(project), PLATFORM], [basename(await realpath(project)), PLATFORM]]);
  for (const [name, repository] of Object.entries(repositories)) {
    const copy = resolve(project, "engineering", folder, basename(repository));
    const path = await realpath(copy).catch((cause) => {
      if (cause.code !== "ENOENT") throw cause;
      throw new Error(`${MAP}: ${name} has no local copy at ${copy}. Clone ${repository} there`, { cause });
    });
    const common = await commonDir(path);
    for (const key of [common, basename(path)]) {
      if (taken.has(key)) throw new Error(`${MAP}: ${name} and ${taken.get(key)} share the checkout or folder name ${path}`);
      taken.set(key, name);
    }
    const origin = nameOf(await git(path, ["remote", "get-url", "origin"], 2) ?? "");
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
