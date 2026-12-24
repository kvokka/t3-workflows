// The checks of a project for bootstrap and launch: node project.mjs in the root.
import { basesFrom, programId } from "../src/program/bases.mjs";
import {
  TREE_STATUS, blob, checkRoadmap, commonDir, gateIn, goalPath, loopOnly, mapAt, mapSource, modesAt, projectMap,
  regularPath, selectBases, selectProjects, sharedRoot, stateOf, worktreesIn,
} from "../src/project/map.mjs";
import { commitOf } from "../src/git/revisions.mjs";
import { checkProjects } from "../src/project/system.mjs";
import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { parseArgs, promisify } from "node:util";

const run = promisify(execFile);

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

// --goal names a file explicitly. A workflow's free-form goal can also be plain text.
const checkGoalFile = async (root, file, commit, compare, program) => {
  const read = async (ref) => {
    if (!await regularPath(root, file, ref, "--goal")) return;
    return ref ? blob(root, ref, file) : readFile(join(root, file), "utf8");
  };
  const selected = await read(commit);
  // Completion verifies the retirement commit when resuming after PRD deletion.
  if (!selected?.trim() && !(program && file === "PRD.md" && selected === undefined))
    throw new Error(`--goal needs a nonempty file: ${file} in ${commit ?? root}`);
  if (compare && selected !== await read())
    throw new Error(`Working files differ from ${commit}: ${file}`);
};

const readEntry = async (key) => {
  const { stdout } = await run("t3", ["workflow", "store", "list", key, "--json"], { timeout: 60_000 });
  return JSON.parse(stdout).find((entry) => entry.key === key)?.value;
};

// Use the same source of starting commits as the program. Only unedited markers
// written by the authenticated account can supply its ledger.
const ledgerOf = async (cwd, branch, issue) => {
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
  if (values.ci !== undefined && (values.member === undefined || !values.ci.trim()))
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
  if ((program === undefined) !== (issue === undefined) || issue?.trim() === "")
    throw new Error("--program and --issue go together: the program's id and its issue URL");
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
    selected = await selectProjects(main, branch, records, base, { goal: goal ?? saved?.file, initialRoot: saved?.initialRoot });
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
