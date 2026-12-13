// Project checks shared by bootstrap (node project.mjs in the root) and the workflows.
// Read only. Never run a project's commands to validate its configuration.
import { execFile } from "node:child_process";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { json } from "node:stream/consumers";
import { parseArgs, promisify } from "node:util";

export const STATUS = ["status", "--untracked-files=all"];
export const TREE_STATUS = ["--no-optional-locks", ...STATUS, "--porcelain=v2", "--branch", "--no-ahead-behind"];
export const stateOf = (stdout, cwd) => {
  const head = /^# branch\.oid (.+)$/m.exec(stdout)?.[1];
  const branch = /^# branch\.head (.+)$/m.exec(stdout)?.[1];
  if (!head || !branch) throw new Error(`Cannot read Git status in ${cwd}`);
  return { head, branch, dirty: stdout.split("\n").filter((line) => line && !line.startsWith("#")).length };
};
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
const blob = async (cwd, commit, file) => (await git("git", ["cat-file", "blob", `${commit}:${file}`], { cwd })).stdout;

export const commitOf = async (cwd, base) => {
  try {
    return (await git("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${base}^{commit}`], { cwd })).stdout.trim();
  } catch (cause) {
    if (cause.code === 1) throw new Error(`the base "${base}" names no commit in ${cwd}`);
    throw new Error(`git rev-parse in ${cwd}: ${cause.stderr?.trim() || cause.message}`);
  }
};
const mapSource = async (root, commit) => {
  if (!commit) return readFile(join(root, "epic.json"), "utf8").catch(optional);
  const { stdout } = await git("git", ["ls-tree", "--name-only", commit, "--", "epic.json"], { cwd: root });
  if (stdout) return blob(root, commit, "epic.json");
};
export const mapAt = async (root, required, base = "HEAD") => {
  const commit = await commitOf(root, base);
  const source = await mapSource(root, commit);
  if (required && source === undefined) throw new Error(`${root} has no readable epic.json`);
  return { ...await projectMap(root, source), commit };
};
export const loopOnly = (repos) => Object.keys(repos).every((name) => name === "root");

export const scriptsIn = async (cwd, commit, compare = false) => {
  const file = commit ? `${cwd}@${commit}:t3.json` : join(cwd, "t3.json");
  const source = commit
    ? await blob(cwd, commit, "t3.json")
    : await readFile(file, "utf8").catch(optional);
  if (compare && source !== await readFile(join(cwd, "t3.json"), "utf8").catch(optional))
    throw new Error(`Working files differ from ${commit}: ${cwd}/t3.json`);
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

export const gateIn = async (cwd, commit, compare = false) => {
  const scripts = await scriptsIn(cwd, commit, compare);
  const command = (name) => scripts.find((s) => s.name === name)?.command;
  const ci = command("ci");
  if (!ci) throw new Error(`${cwd}/t3.json has no script named ci`);
  const fix = command("ci-fix");
  return { ci, ...(fix ? { fix } : {}) };
};

export const repoVariable = (name) => `EPIC_REPO_${name.toUpperCase().replaceAll("-", "_")}`;
const git = promisify(execFile);
// Git separates fields and records with NULs. Paths and lock reasons can contain newlines.
export const worktreesIn = async (cwd) => {
  const { stdout } = await git("git", ["worktree", "list", "--porcelain", "-z"], { cwd, timeout: 60_000, maxBuffer: 64 << 20 });
  return stdout.split("\0\0").filter(Boolean).map((record) => {
    const fields = record.split("\0");
    const value = (key) => fields.find((field) => field.startsWith(key))?.slice(key.length);
    return { path: value("worktree "), branch: value("branch refs/heads/"), lock: value("locked ") };
  });
};

export const commonDir = async (cwd) => {
  const path = await realpath(cwd);
  const { stdout } = await git("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd, timeout: 60_000 });
  // Match the known root first. Either absolute path can itself contain a newline.
  const prefix = path + "\n";
  if (!stdout.startsWith(prefix)) throw new Error(`${cwd} is not a Git root`);
  const common = stdout.slice(prefix.length, -1);
  if (!isAbsolute(common)) throw new Error(`Expected an absolute path: ${common}`);
  return realpath(common);
};
// The CLI runs without T3's Schema. Check the Model fields of sessions.mjs before any worktree setup.
const model = (coder) => object(coder) && text(coder.instanceId) && text(coder.model) &&
  (coder.options === undefined || (Array.isArray(coder.options) && coder.options.every((option) =>
    text(option?.id) && ["string", "boolean"].includes(typeof option.value))));

export const projectMap = async (root, source) => {
  const { repos: entries, roadmap = "engineering/roadmap.md" } = source === undefined ? { repos: {} } : parse(source, "epic.json");
  if (!text(roadmap)) throw new Error("epic.json: roadmap must be a nonblank string");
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
    if (repo.about !== undefined && typeof repo.about !== "string") throw new Error(`epic.json: ${name}.about must be a string`);
    if (repo.coder !== undefined && !model(repo.coder))
      throw new Error(`epic.json: ${name}.coder needs instanceId, model and optional options [{ id, value: string or boolean }]`);
    if (Object.hasOwn(repo, "ci")) throw new Error(`epic.json: configure ${name}'s CI only in its t3.json`);
    const path = resolve(root, repo.path);
    const folder = basename(path);
    if (folders.has(folder))
      throw new Error(`epic.json: ${folders.get(folder)} and ${name} (${path}) share the worktree folder "${folder}"`);
    folders.set(folder, `${name} (${path})`);
    const common = await commonDir(path);
    if (roots.has(common)) throw new Error(`epic.json: ${path} must name a distinct Git root`);
    roots.add(common);
    repos[name] = { path, about: repo.about ?? "", ...(repo.coder ? { coder: repo.coder } : {}) };
  }
  return { repos, roadmap };
};

export const OVERVIEW = "engineering/system/overview.md";
const ALWAYS = ["engineering/system/rules.md", OVERVIEW];
export const TOPICS = "engineering/system/rules";

// Read the same file set from the checkout or from the selected tree. A symlink can
// otherwise point to the right text on one machine and disappear in the next checkout.
export const systemIn = async (root, commit, required = false) => {
  const files = new Map();
  const dirs = ["engineering", "engineering/system", TOPICS];
  if (commit) {
    // Include each parent itself and descend only as far as the topic files.
    const { stdout } = await git("git", ["ls-tree", "-tz", commit, "--", ...dirs, `${TOPICS}/`], { cwd: root });
    for (const row of stdout.split("\0").filter(Boolean)) files.set(row.slice(row.indexOf("\t") + 1), row.slice(0, 6));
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

// The map pins the root. Resolve the same ref independently in each member.
export const selectBases = async (projects, commit, base) => {
  for (const [name, repo] of Object.entries(projects))
    repo.base = name === "root" ? commit : await commitOf(repo.path, base);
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

// Read the map and root files here. Resolve its paths from the main checkout, just as a run will.
const check = async () => {
  const { values } = parseArgs({ options: { system: { type: "string" }, base: { type: "string" }, worktree: { type: "string", multiple: true }, t3: { type: "boolean" } } });
  const root = process.cwd();
  const [{ path: main }] = await worktreesIn(root);
  const local = await mapSource(root);
  const selected = values.base === undefined ? null : await mapAt(main, false, values.base);
  const { repos } = selected ?? await projectMap(main, local);
  const projects = { root: { path: main }, ...repos };
  const route = loopOnly(repos) ? "review-loop" : "epic";
  if (selected) console.log(`Program route at ${values.base}: ${route}`);
  if (values.system !== undefined) {
    const expected = values.system.split(",").sort().join(",");
    const actual = Object.keys(projects).sort().join(",");
    if (expected !== actual)
      throw new Error(`Expected --system ${expected}, got ${actual} (${route}). Check epic.json against the system overview.`);
  }
  if (selected) {
    if (local !== await mapSource(main, selected.commit)) throw new Error(`Working files differ from ${values.base}: root/epic.json`);
    await selectBases(projects, selected.commit, values.base);
  }
  const places = { root };
  for (const entry of values.worktree ?? []) {
    const [, name, path] = /^([^=]+)=(.+)$/.exec(entry) ?? [];
    if (!name || !Object.hasOwn(projects, name) || Object.hasOwn(places, name))
      throw new Error(`--worktree needs a distinct member=path from epic.json, got ${entry}`);
    places[name] = await realpath(path);
  }
  for (const [name, { path }] of Object.entries(projects)) {
    const cwd = places[name] ??= await realpath(path);
    if (cwd !== path && await commonDir(cwd) !== await commonDir(path))
      throw new Error(`${cwd} is not a worktree of ${path}`);
    const { head, dirty } = stateOf((await git("git", TREE_STATUS, { cwd, maxBuffer: 64 << 20 })).stdout, cwd);
    const changes = dirty ? " + local changes" : "";
    console.log(`${name}  ${path}${cwd === path ? "" : `\n  checking ${cwd}`}\n  ${head}${changes}`);
    const commit = projects[name].base;
    if (commit) console.log(`  starts at ${commit}${commit === head ? "" : " (different from working HEAD)"}`);
  }
  await checkProjects(projects, places, values.system !== undefined);
  if (!values.t3) return;
  if (process.stdin.isTTY) throw new Error("Pipe the T3 project list as a JSON array to --t3");
  const listed = await json(process.stdin);
  if (!Array.isArray(listed)) throw new Error("Expected a JSON array of T3 projects");
  const missing = Object.values(projects).filter(({ path }) =>
    !listed.some((p) => p?.workspaceRoot === path && p.archivedAt == null && p.deletedAt == null));
  if (missing.length) throw new Error(`No active T3 project at ${missing.map(({ path }) => path).join(", ")}`);
  console.log("All project paths registered in T3");
};

if (import.meta.main) {
  try {
    await check();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
