// Project checks shared by bootstrap (node project.mjs in the root) and the workflows.
// Never run a project's commands to validate its configuration.
import { basesFrom, checkMembers, programId } from "./program-bases.mjs";
import { commitOf, selectSource } from "./project-revisions.mjs";
import { execFile } from "node:child_process";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, normalize, relative, resolve } from "node:path";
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
const blob = async (cwd, commit, file) => (await run("git", ["cat-file", "blob", `${commit}:${file}`], { cwd })).stdout;

const mapSource = async (root, commit) => {
  if (!commit) return readFile(join(root, "epic.json"), "utf8").catch(optional);
  const { stdout } = await run("git", ["ls-tree", "--name-only", commit, "--", "epic.json"], { cwd: root });
  if (stdout) return blob(root, commit, "epic.json");
};
export const mapAt = async (root, required, base = "HEAD", goal) => {
  const commit = await commitOf(root, base);
  const source = await mapSource(root, commit);
  if (required && source === undefined) throw new Error(`${root} has no readable epic.json`);
  return { ...await projectMap(root, source, commit, root, goal), commit };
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
const run = promisify(execFile);
// Git separates fields and records with NULs. Paths and lock reasons can contain newlines.
export const worktreesIn = async (cwd) => {
  const { stdout } = await run("git", ["worktree", "list", "--porcelain", "-z"], { cwd, timeout: 60_000, maxBuffer: 64 << 20 });
  return stdout.split("\0\0").filter(Boolean).map((record) => {
    const fields = record.split("\0");
    const value = (key) => fields.find((field) => field.startsWith(key))?.slice(key.length);
    return { path: value("worktree "), branch: value("branch refs/heads/"), lock: value("locked ") };
  });
};

// A standalone member pins checks to the committed root map, even if the checkout moves.
export const sharedRoot = async ({ root, head }, project) => {
  if (!isAbsolute(root)) throw new Error(`Expected an absolute path: ${root}`);
  root = await realpath(root);
  if ((await worktreesIn(root))[0].path !== root) throw new Error(`Use the main checkout of ${root}`);
  const { repos, commit } = await mapAt(root, true, head);
  if (commit !== head) throw new Error("shared.head must be the full root commit SHA");
  for (const [name, repo] of Object.entries(repos))
    if (name !== "root" && await realpath(repo.path) === project) return { root, head };
  throw new Error(`${project} is not a member of ${root} at ${head}`);
};

export const commonDir = async (cwd) => {
  const path = await realpath(cwd);
  const { stdout } = await run("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd, timeout: 60_000 });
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

const sharedChecks = (name, paths) => {
  if (paths === undefined) return [];
  if (name === "root" || !Array.isArray(paths) || !paths.length || paths.some((path) =>
    !text(path) || /[\0*?\[\]]/.test(path) || path.split("/").some((part) => !part || part === "." || part === "..")))
    throw new Error(`epic.json: ${name}.sharedChecks needs a member and literal file or directory paths relative to the root`);
  return paths;
};

// Compare both declarations, so removing a dependency in the same commit cannot skip its gate.
export const changedChecks = async (root, base, head, members) => {
  const declarations = async (commit) => {
    const source = await mapSource(root, commit);
    return source === undefined ? {} : parse(source, "epic.json").repos;
  };
  const { stdout } = await run("git", ["diff", "--no-renames", "--name-only", "-z", base, head, "--"],
    { cwd: root, maxBuffer: 64 << 20 });
  const changed = stdout.split("\0");
  const after = await declarations(head);
  const before = changed.includes("epic.json") ? await declarations(base) : after;
  return members.filter((name) => {
    const paths = new Set(sharedChecks(name, after[name]?.sharedChecks));
    const old = new Set(sharedChecks(name, before[name]?.sharedChecks));
    if (old.size !== paths.size || !old.isSubsetOf(paths)) return true;
    return [...paths].some((path) => changed.some((file) => file === path || file.startsWith(path + "/")));
  });
};

const outside = (file) => file === ".." || file.startsWith("../");
export const goalPath = (root, goal) => {
  const value = goal?.trim();
  if (!value || /[\r\n\0]/.test(value) || value.length > 4096) return null;
  const file = isAbsolute(value) ? relative(root, value) : normalize(value);
  if (outside(file)) throw new Error("A goal file must be inside the root repository");
  return file;
};

const modesAt = async (root, commit, paths) => {
  const { stdout } = await run("git", ["--literal-pathspecs", "ls-tree", "-tz", commit, "--", ...paths],
    { cwd: root, maxBuffer: 64 << 20 });
  const modes = new Map();
  for (const row of stdout.split("\0").filter(Boolean)) modes.set(row.slice(row.indexOf("\t") + 1), row.slice(0, 6));
  return modes;
};

// A declaration may precede the file it protects. Flag possible typos at handoff.
const warnMissingChecks = async (root, commit, source) => {
  if (!source) return;
  const checks = Object.entries(JSON.parse(source).repos).flatMap(([name, repo]) =>
    (repo.sharedChecks ?? []).map((path) => ({ name, path })));
  if (!checks.length) return;
  const modes = await modesAt(root, commit, checks.map(({ path }) => path));
  for (const { name, path } of checks)
    if (!modes.has(path))
      console.warn(`Warning: ${name}.sharedChecks path ${JSON.stringify(path)} is absent from root at ${commit}. Verify the gate's inputs.`);
};

// A missing plan or parent is fine. A link can turn a later write into a change
// to the goal or another checkout, even when the leaf does not yet exist.
export const regularPath = async (root, file, commit, label) => {
  const parts = file.split("/");
  const paths = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
  const modes = commit && await modesAt(root, commit, paths);
  for (const path of paths) {
    const entry = modes ? modes.get(path) : await lstat(join(root, path)).catch(optional);
    if (!entry) return false;
    const valid = path === file
      ? modes ? entry.startsWith("100") : entry.isFile()
      : modes ? entry === "040000" : entry.isDirectory();
    if (!valid) throw new Error(`${label} needs a regular file inside the root, without symlinks: ${path}`);
  }
  return true;
};

// --goal names a file explicitly. A workflow's free-form goal can also be plain text.
const checkGoalFile = async (root, file, commit, compare, program) => {
  const read = async (ref) => {
    if (!await regularPath(root, file, ref, "--goal")) return;
    return ref ? blob(root, ref, file) : readFile(join(root, file), "utf8");
  };
  const selected = await read(commit);
  // Completion verifies the retirement commit when resuming after PRD deletion.
  if (!text(selected) && !(program && file === "PRD.md" && selected === undefined))
    throw new Error(`--goal needs a nonempty file: ${file} in ${commit ?? root}`);
  if (compare && selected !== await read())
    throw new Error(`Working files differ from ${commit}: ${file}`);
};

export const checkRoadmap = async (root, roadmap, commit, goal) => {
  if (!text(roadmap)) throw new Error("epic.json: roadmap must be a nonblank string");
  const path = normalize(roadmap);
  if (path === "." || outside(path) || isAbsolute(path) || path.endsWith("/") || /[\0\r\n]/.test(path) ||
      path.split("/").includes(".git") || ["epic.json", "t3.json", "PRD.md", goalPath(root, goal)].includes(path))
    throw new Error("epic.json: roadmap needs its own path inside the root, separate from the goal and configuration");
  await regularPath(root, path, commit, "epic.json: roadmap");
  return path;
};

export const projectMap = async (root, source, commit, checkout = root, goal) => {
  const { repos: entries, roadmap: plan = "engineering/roadmap.md" } = source === undefined ? { repos: {} } : parse(source, "epic.json");
  const roadmap = await checkRoadmap(checkout, plan, commit, goal);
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
    sharedChecks(name, repo.sharedChecks);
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

// Recovery reads the map at the planned root tip. Setup checks every journalled
// commit again without fetching or switching to a different map after a pause.
export const selectProjects = async (root, branch, issue, records, base, { goal, initialRoot, resume, localOnly } = {}) => {
  const projects = {};
  const select = async (name, repo) => {
    const start = name === "root" ? initialRoot ?? base : base;
    const { head, local, tip } = await selectSource(repo.path, branch, issue, records[name], start, { localOnly });
    if (resume && head !== resume.heads[name])
      throw new Error(`${name} changed during recovery. Start a new run to read the program history again.`);
    projects[name] = { ...repo, base: head, local, tip };
  };
  await select("root", { path: root });
  const { repos, roadmap } = resume ?? await mapAt(root, false, projects.root.base, goal);
  const paths = await checkMembers(root, records, repos);
  for (const [name, repo] of Object.entries(repos))
    if (name !== "root") await select(name, resume ? { path: repo } : repo);
  return { repos, roadmap, projects, paths };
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

const readEntry = async (key) => {
  const { stdout } = await run("t3", ["workflow", "store", "list", key, "--json"], { timeout: 60_000 });
  return JSON.parse(stdout).find((entry) => entry.key === key)?.value;
};

// Use the same source of starting commits as the program. Only unedited markers
// written by the authenticated account can supply a GitHub program's ledger.
const ledgerOf = async (cwd, branch, issue) => {
  if (!issue) {
    const records = await readEntry(`${branch}/bases`) ?? {};
    if (!object(records) || Object.values(records).some((r) => !text(r?.path) || !/^[0-9a-f]{40}$/.test(r.head)))
      throw new Error(`Invalid starting records in ${branch}/bases`);
    return records;
  }
  const options = { cwd, timeout: 60_000, maxBuffer: 64 << 20 };
  const query = `query($url: URI!, $endCursor: String) {
    resource(url: $url) { ... on Issue { comments(first: 100, after: $endCursor) {
      nodes { body viewerDidAuthor lastEditedAt } pageInfo { hasNextPage endCursor }
    } } }
  }`;
  const { stdout } = await run("gh", ["api", "graphql", "--paginate", "--slurp", "-f", `query=${query}`, "-f", `url=${issue}`], options);
  const rows = JSON.parse(stdout).flatMap(({ data }) => data.resource.comments.nodes);
  return basesFrom(branch, rows.filter((c) => c.viewerDidAuthor && !c.lastEditedAt).map((c) => c.body));
};

const workingState = async (cwd) => stateOf((await run("git", TREE_STATUS, { cwd, maxBuffer: 64 << 20 })).stdout, cwd);

// Bootstrap compares edited inputs with the commits. Launch checks the committed
// inputs directly, even when another branch is checked out in the main folders.
const check = async () => {
  const string = { type: "string" };
  const { values } = parseArgs({ options: {
    system: string, base: string, worktree: { ...string, multiple: true }, t3: { type: "boolean" },
    program: string, issue: string, goal: string, launch: string,
    member: string, ci: string,
  } });
  const { launch, program, issue } = values;
  if (values.ci !== undefined && (values.member === undefined || !text(values.ci)))
    throw new Error("--ci needs --member and a one-off CI command");
  if (values.member !== undefined) {
    if (Object.keys(values).some((key) => !["member", "base", "ci"].includes(key)))
      throw new Error("Use --member <worktree> with only --base <root ref> and optional --ci <command>");
    const [{ path: root }] = await worktreesIn(process.cwd());
    const worktree = await realpath(values.member);
    const trees = await worktreesIn(worktree);
    const project = trees[0].path;
    if (!trees.some((entry) => entry.path === worktree)) throw new Error(`${worktree} is not registered in ${project}`);
    const shared = await sharedRoot({ root, head: await commitOf(root, values.base ?? "HEAD") }, project);
    const { head: memberHead, branch, dirty } = await workingState(worktree);
    if (branch === "(detached)" || memberHead === "(initial)" || dirty)
      throw new Error(`Use a clean member worktree on a branch with a commit: ${worktree}`);
    if (!values.ci) await gateIn(worktree, memberHead, true);
    console.log(JSON.stringify({ project, worktree, memberHead, shared }));
    return;
  }
  if (launch !== undefined && (!["epic", "program"].includes(launch) || !values.t3 || values.worktree))
    throw new Error("Use --launch epic or --launch program with --t3 and no --worktree");
  if (program !== undefined && (launch === "epic" || !programId.test(program)))
    throw new Error("--program needs the id of a continuing program");
  if (issue !== undefined && (!program || !text(issue))) throw new Error("--issue needs --program and its issue URL");
  const root = process.cwd();
  const [{ path: main }] = await worktreesIn(root);
  const local = launch ? undefined : await mapSource(root);
  const goal = goalPath(main, values.goal);
  if (values.goal !== undefined && (!goal || goal.split("/").includes(".git")))
    throw new Error("--goal needs a file inside the root repository");
  const base = values.base ?? (launch || program || goal ? "HEAD" : undefined);
  const branch = program && `program/${program}`;
  let selected;
  if (branch) {
    const records = await ledgerOf(main, branch, issue);
    // A run can stop after saving its name but before recording the starting commits.
    const saved = records.root ? null : await readEntry(`${branch}/name`);
    selected = await selectProjects(main, branch, issue, records, base, { goal: goal ?? saved?.file, initialRoot: saved?.initialRoot });
  } else if (base !== undefined) selected = await mapAt(main, launch === "epic", base, goal);
  else selected = await projectMap(main, local, undefined, root, goal);
  const projects = selected.projects ?? { root: { path: main }, ...selected.repos };
  if (goal) await checkGoalFile(root, goal, selected.commit ?? projects.root.base, !launch, program);
  const route = loopOnly(selected.repos) ? "review-loop" : "epic";
  if (base !== undefined && launch !== "epic") console.log(`Program route at ${branch ?? base}: ${route}`);
  if (values.system !== undefined) {
    const expected = values.system.split(",").sort().join(",");
    const actual = Object.keys(projects).sort().join(",");
    if (expected !== actual)
      throw new Error(`Expected --system ${expected}, got ${actual} (${route}). Check epic.json against the system overview.`);
  }
  if (base !== undefined) {
    if (!launch && local !== await mapSource(main, selected.commit ?? projects.root.base))
      throw new Error(`Working files differ from ${branch ?? base}: root/epic.json`);
    if (!launch) {
      await warnMissingChecks(main, selected.commit ?? projects.root.base, local);
      await checkRoadmap(root, selected.roadmap, undefined, goal);
    }
    if (!branch) await selectBases(projects, selected.commit, base);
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
    const { head, dirty } = await workingState(cwd);
    const changes = dirty ? " + local changes" : "";
    console.log(`${name}  ${path}${cwd === path ? "" : `\n  checking ${cwd}`}\n  ${head}${changes}`);
    const commit = projects[name].base;
    if (commit) console.log(`  starts at ${commit}${commit === head ? "" : " (different from working HEAD)"}`);
  }
  await checkProjects(projects, launch ? undefined : places, values.system !== undefined);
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
