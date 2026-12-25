// Engineering Principles in a project: the plugin gives each session the laws of its preset. A run tells it which
// revisions of the other repositories a task works with, and asks it before the first session whether a launch would hold.
import { execFile } from "node:child_process";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parse } from "smol-toml";
import { scratchFolder } from "../engine/files.mjs";
import { tryPromise } from "../engine/step.mjs";
import { git, optional, textAt } from "../git/read.mjs";
import { nameOf, PLATFORM } from "./platform.mjs";

const SETTINGS = ".engineering-principles.toml";

const connection = async (path, commit) => {
  const source = await textAt(path, commit, SETTINGS);
  if (source === undefined) return null;
  let settings;
  try {
    settings = parse(source);
  } catch (cause) {
    throw new Error(`${SETTINGS} of ${path} does not parse: ${cause.message.split("\n")[0]}`, { cause });
  }
  const { platform, platformPath } = settings;
  return typeof platform === "string" && typeof platformPath === "string" ? { platform, platformPath } : null;
};
// A session takes the revision file only in a repository that is connected to the platform. The plugin refuses the
// first message elsewhere.
export const connectedTo = async (path, commit, platform) => {
  const connected = await connection(path, commit);
  if (!connected) return false;
  const origin = nameOf(await git(platform, ["remote", "get-url", "origin"], 2) ?? "");
  return connected.platform.toLowerCase() === origin.toLowerCase();
};
// The laws a repository takes from its platform, as the Git tree that holds them; "" without any. `checkout` is the
// platform's worktree in an epic. Otherwise its default branch counts, as for a session that names no revision.
export const sharedLaws = async (project, commit, checkout) => {
  const connected = await connection(project, commit);
  if (!connected) return "";
  const cwd = checkout ?? resolve(project, connected.platformPath);
  if (!await stat(cwd).catch(optional)) return "";
  const tree = async (ref) => (await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}:engineering/laws`], 1))?.trim();
  return (checkout ? undefined : await tree("refs/remotes/origin/HEAD")) ?? await tree("HEAD") ?? "";
};

// The revision file of each repository of `projects` that takes one: `refs` gives the branch or commit every repository
// stands at. The active repository is read from its own checkout. The files go with the run's working copies.
export const writeRefs = (runId, name, projects, refs) => tryPromise(async () => {
  const files = {};
  for (const [repo, { path, base }] of Object.entries(projects)) {
    if (repo !== PLATFORM && !await connectedTo(path, base, projects[PLATFORM].path)) continue;
    const others = Object.keys(projects).filter((other) => other !== repo);
    if (!others.length) continue;
    const file = join(scratchFolder(runId), "refs", name, `${repo}.toml`);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, `[refs]\n${others.map((other) => `${other} = ${JSON.stringify(refs[other])}`).join("\n")}\n`, { mode: 0o600 });
    files[repo] = file;
  }
  return files;
});

const call = (file, args, cwd) => new Promise((done) => {
  execFile(file, args, { cwd, timeout: 60_000, maxBuffer: 16 << 20 }, (error, stdout, stderr) =>
    done({ failed: !!error, absent: error?.code === "ENOENT", stdout, out: (stdout + stderr).trim() || error?.message }));
});
export const NOT_INSTALLED = "Engineering Principles is not installed here: sessions get no laws from it";
// Whether the plugin would accept a session with these presets in `worktree`; what it says, or that it is not there.
export const checkPresets = async (worktree, presets, refs) => {
  const listed = await call("claude", ["plugin", "list", "--json"]);
  if (listed.absent) return NOT_INSTALLED;
  if (listed.failed) throw new Error(`Cannot tell whether Engineering Principles is installed. claude plugin list: ${listed.out}`);
  const plugin = JSON.parse(listed.stdout).find(({ id, enabled }) => id.startsWith("engineering-principles@") && enabled);
  if (!plugin) return NOT_INSTALLED;
  const parts = new Set();
  for (const preset of presets) {
    const { failed, stdout, out } = await call("python3", ["-B", join(plugin.installPath, "hooks/session/start.py"),
      "--project", worktree, "--check-preset", preset, ...(refs ? ["--refs", refs] : [])], worktree);
    if (failed) throw new Error(`Engineering Principles refuses a session with the preset ${preset} in ${worktree}: ${out}`);
    const policy = JSON.parse(stdout);
    if (policy.interfaceVersion !== 1) throw new Error(`Unknown policy version ${policy.interfaceVersion} of Engineering Principles`);
    for (const { name } of policy.split) parts.add(name);
  }
  return `Engineering Principles accepts ${presets.join(" and ")}` + (parts.size ? `. It sends in parts: ${[...parts].join(", ")}` : "");
};
