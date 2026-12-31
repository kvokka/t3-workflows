#!/usr/bin/env -S bun --config=/dev/null --no-env-file
// Whether a run can start in a project, before it costs anything.
//
//   bin/check-project.mjs [--workflow <name>] [--base <ref>]
//     [--goal <file>] [--program <id> [--issue <address>]]
//
// The name is `review-loop`, `epic` or `program`. For a review loop run it in the checkout the loop works in. For the others run it in the platform repository: they start
// from its main checkout. With `--program` it looks at a program that goes on: the commits are those its branches, its
// records and origin lead to. It reads files, Git, T3 and GitHub, and changes nothing. The pre-push hooks of the project
// run, as at a push.
// Each line says `ok`, `note` (it works, with this effect) or `fail` (what is missing and how to get it).
// Exit code 0: a run can start. 1: something is missing. 2: wrong arguments.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { retried } from "../src/engine/network.mjs";
import { forPeople } from "../src/engine/secrets.mjs";
import { commitOf, git } from "../src/git/read.mjs";
import { worktreesIn } from "../src/git/registry.mjs";
import { goesOnFrom, programId, reportsNowhere } from "../src/program/preflight.mjs";
import { budgetsIn } from "../src/project/budgets.mjs";
import { inCopy, loopBranchIn, stateIn } from "../src/project/checkout.mjs";
import { checkRoadmap, goalFile, isRetired, PRD } from "../src/project/goal.mjs";
import { authorIn, checkPush } from "../src/project/host.mjs";
import { ghRepoOf, membersAt, PLATFORM } from "../src/project/platform.mjs";
import { connectedTo, presetsIn, refsText, sessionsIn } from "../src/project/principles.mjs";
import { checkReaders } from "../src/project/reader.mjs";
import { checkPrograms } from "../src/project/programs.mjs";
import { gateIn, scriptsIn } from "../src/project/scripts.mjs";
import { loadSettings, settingsPath } from "../src/settings/file.mjs";
import { checkInstances } from "../src/settings/instances.mjs";
import { presetOf, ROLES_OF } from "../src/settings/roles.mjs";
import { LIST, namesIn, personalNames } from "../src/settings/trusted-users.mjs";

const OVERVIEW = "engineering/docs/platform/"; // where the prompts of `epic` send the sessions that plan

const options = () => {
  const string = { type: "string" };
  try {
    const { values } = parseArgs({ options: { workflow: { ...string, default: "review-loop" }, base: string, goal: string, program: string, issue: string } });
    const { workflow, goal, program, issue } = values;
    if (!Object.hasOwn(ROLES_OF, workflow)) throw new Error(`--workflow must be one of ${Object.keys(ROLES_OF).join(", ")}`);
    for (const [name, value] of Object.entries({ goal, program }))
      if (value !== undefined && workflow !== "program") throw new Error(`--${name} belongs to --workflow program`);
    if (program !== undefined && !programId.test(program)) throw new Error("--program must be the id of a program, as in its branch program/<id>");
    if (issue !== undefined && program === undefined) throw new Error("--issue belongs to --program");
    return values;
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
};

const run = (file, args, cwd, env) => retried(() => new Promise((done, fail) => {
  execFile(file, args, { cwd, env, timeout: 60_000, maxBuffer: 16 << 20 }, (error, stdout, stderr) =>
    error ? fail(new Error(error.code === "ENOENT" ? `${file} is not on PATH` : `${file} ${args.slice(0, 2).join(" ")}: ${forPeople((stderr || stdout || error.message).trim().split("\n")[0], env)}`)) : done(stdout));
}));

// Every check runs, and its failure is one line of the report.
const check = async (what, body) => {
  try {
    const said = await body();
    for (const line of [said].flat().map((one) => forPeople(one))) console.log(line.startsWith("note ") ? line : `ok   ${what}: ${line}`);
    return true;
  } catch (error) {
    process.exitCode = 1;
    console.log(`fail ${what}: ${forPeople(error.message)}`);
    return false;
  }
};

const { workflow, base, goal, program, issue } = options();
const alone = workflow === "review-loop";
// T3 knows a project by its main checkout, which Git lists first. A loop works in this one. A machine without `flock` learns
// that from the check of its programs, so the list also comes without its lock.
const [main, here] = await worktreesIn(process.cwd()).catch(async () =>
  [{ path: /^worktree ([^\0]+)/.exec(await git(process.cwd(), ["worktree", "list", "--porcelain", "-z"]))[1] }])
  .then(async ([{ path }]) => [path, (await git(process.cwd(), ["rev-parse", "--show-toplevel"])).trim()])
  .catch((error) => {
    console.error(`Run this in a Git checkout of the project. ${error.message}`);
    process.exit(1);
  });
const project = alone ? here : main;
let settings;

await check("settings", async () => {
  settings = await loadSettings();
  const { roles, instances } = settings;
  await checkInstances(instances, Object.fromEntries(ROLES_OF[workflow].map((role) => [role, roles[role]])));
  const file = settingsPath().replace(homedir(), "~");
  const source = existsSync(settingsPath()) ? file : `the defaults, without a file at ${file}`;
  return `${source}, coder ${roles.coder.model} on ${instances[roles.coder.client]}, reviewer ${roles.reviewer.model} on ${instances[roles.reviewer.client]}`;
});

// What an epic needs only for its issue is a note for it: without one it reaches no GitHub.
const onGitHub = (what, body) => check(what, async () => {
  try {
    return await body();
  } catch (error) {
    if (workflow !== "epic") throw error;
    return `note ${what}: ${error.message}. An epic with an issue needs this, one without does not`;
  }
});

const programsFor = async (github) => (await checkPrograms({ github, identity: settings?.commands.identity })).join(", ");
if (await check("programs", () => programsFor(workflow === "program")) && workflow === "epic")
  await onGitHub("programs for an issue", () => programsFor(true));

// The repositories by name: the path, what a run starts from as Git resolves it there (`base`), and `why`, where a program
// that goes on has it from.
let projects = { [PLATFORM]: { path: project, base: base ?? "HEAD" } };
const membersOf = () => Object.keys(projects).filter((name) => name !== PLATFORM);
const route = () => `${membersOf().length ? "an epic" : "a review loop"} builds each milestone`;
let known = true; // whether the map, or the history of the program, could be read
if (program !== undefined)
  known = await check("program", async () => {
    const branch = `program/${program}`;
    const found = await goesOnFrom(project, program, { base, goal, issue, identity: settings?.commands.identity });
    const whyOf = (name, { base: head, local, tip }) => {
      if (!local && !tip) return found.records[name] ? `the recorded start, without a branch ${branch} yet` : "new to the program";
      if (head !== local) return `${branch} on origin, which ${local ? "is ahead of" : "is missing in"} this clone`;
      return `${branch} in this clone${tip === local ? "" : tip ? ", ahead of origin" : ", not on origin"}`;
    };
    projects = Object.fromEntries(Object.entries(found.projects).map(([name, source]) => [name, { ...source, why: whyOf(name, source) }]));
    return found.issue ? `${found.issue} goes on, and ${route()}`
      : [`${branch} goes on, and ${route()}`, "note program: no issue names it as its own, so a run opens one. If it has an issue, give the address with --issue"];
  });
else if (!alone)
  known = await check("repositories", async () => {
    const { members } = await membersAt(project, base, { required: workflow === "epic" });
    for (const [name, { path }] of Object.entries(members)) projects[name] = { path, base: base ?? "HEAD" };
    return membersOf().length ? `${membersOf().join(", ")} in local copies` : `only this one, so ${route()}`;
  });
if (known && membersOf().length)
  await check("overview", async () =>
    (await git(project, ["ls-tree", "-r", "--name-only", await commitOf(project, projects[PLATFORM].base), "--", OVERVIEW])).trim()
      ? OVERVIEW : `note overview: ${OVERVIEW} holds no page, so the sessions that plan know the repositories by name alone`);

// `use(folder, commit)` with the files a run finds in a repository. A loop works in the checkout as it is.
const startOf = ({ path, base: from }) => commitOf(path, alone ? "HEAD" : from);
const filesAt = async (source, use) => {
  const { path } = source, commit = await startOf(source);
  // The checkout can also have files that Git ignores.
  return alone ? use(path, commit) : inCopy(path, commit, (folder) => use(folder, commit));
};
// A session of an epic or a program gets the commits of the other repositories in a file, as `writeRefs` makes it. Without a commit there the check of
// that repository says so.
const revisionsBeside = async (name) => {
  const refs = {};
  for (const [other, source] of Object.entries(projects)) {
    const commit = other !== name && await startOf(source).catch(() => null);
    if (commit) refs[other] = commit;
  }
  return refs;
};
const withRefs = async (refs, use) => {
  if (!Object.keys(refs).length) return use();
  const folder = await mkdtemp(join(tmpdir(), "t3-refs-"));
  try {
    await writeFile(join(folder, "refs.toml"), refsText(refs));
    return await use(join(folder, "refs.toml"));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};
// A program whose history is unknown has no commits to look at.
for (const [name, source] of Object.entries(known || program === undefined ? projects : {})) {
  const { path } = source;
  await check(`${name} commit`, async () => {
    const lines = [`${await commitOf(path, source.base)} in ${path}${source.why ? `: ${source.why}` : ""}`];
    const { dirty } = await stateIn(path);
    if (dirty && !alone) lines.push(`note ${name}: ${dirty} uncommitted paths stay out of the run`);
    return lines;
  });
  if (alone) await check(`${name} checkout`, async () => `clean, on ${await loopBranchIn(main, path, source.base)}`);
  await check(`${name} CI`, async () => {
    const commit = await startOf(source);
    const { ci, test } = await budgetsIn(path, commit);
    return `\`${await gateIn(path, commit, alone)}\` within ${ci} seconds, one test within ${test}`;
  });
  // A run commits in a linked worktree and on a branch of its own, for which the settings of a person can name another author, or none.
  await check(`${name} author`, async () => {
    const author = await authorIn(path);
    return alone ? author : inCopy(path, await startOf(source), async (copy) => {
      await git(copy, ["symbolic-ref", "HEAD", `refs/heads/${workflow}/${program ?? "00000000"}`]);
      return authorIn(copy);
    });
  });
  if (!alone) await onGitHub(`${name} push`, async () => {
    await checkPush(path);
    return "a dry run reaches its origin with your credentials and passes the local hooks. Branch protection and hooks on the server show only at a real push";
  });
  await check(`${name} in T3`, async () => {
    const registered = name === PLATFORM ? main : path;
    await run("t3", ["thread", "list", "--project", registered, "--json"], path).catch((error) => {
      throw new Error(`${error.message.replace(/\.$/, "")}. Start the T3 server, and register the project with: t3 project add '${registered}'`);
    });
    return "registered";
  });
  if (settings) await check(`${name} laws`, () => filesAt(source, async (folder, commit) => {
    const member = name !== PLATFORM;
    const connected = !member || await connectedTo(path, commit, project);
    const { said, note } = await withRefs(connected ? await revisionsBeside(name) : {}, (refs) =>
      presetsIn(folder, sessionsIn(settings, presetOf, { workflow, member, alone: known && !membersOf().length }), { refs }));
    const lines = [said, note && `note ${name} laws: ${note}`];
    if (said && !connected)
      lines.push(`note ${name}: .engineering-principles.toml names no platform and platformPath, so its sessions do not get the shared laws`);
    return lines.filter(Boolean);
  }));
}
if (settings) await check("reviewers", () => checkReaders(settings, { workflow, alone: known && !membersOf().length }, project));
else console.log("note laws: not checked, and neither are the reviewers, since the settings do not say which clients the sessions use");

if (workflow === "program" && known) {
  await check("plan", async () => {
    const commit = await commitOf(project, projects[PLATFORM].base);
    await checkRoadmap(project, commit, goal);
    if (goal === undefined) return "the goal is a text";
    const found = await goalFile(project, goal, commit);
    // A program removes this file with its last commit, once the goal is reached.
    if (!found && program !== undefined && await isRetired(project, goal, commit)) return `${PRD} is gone at ${commit}, as after a goal that was reached`;
    if (!found?.text?.trim()) throw new Error(`${goal} is no file with text at ${commit}. Commit the goal first`);
    return `the goal is ${found.file}`;
  });
  await check("stand", async () => {
    const scripts = await scriptsIn(project, await commitOf(project, projects[PLATFORM].base));
    const up = scripts.find(({ name }) => name === "stack-up");
    if (!up) return "note stand: no stack-up action or stand:up task. Milestones that need QA or end-to-end tests count as not checked";
    return up.task ? "stand:up and stand:down" : "stack-up and stack-down";
  });
}
if (!alone) {
  // A run works with the repository of its origin on GitHub, whichever `gh` would choose in this folder.
  const github = async (...args) => run("gh", args, project, { ...process.env, GH_REPO: await ghRepoOf(project) });
  await onGitHub("GitHub", async () => {
    const nowhere = workflow === "program" && program === undefined && await reportsNowhere(project);
    if (nowhere) throw new Error(nowhere);
    const { nameWithOwner, viewerPermission } = JSON.parse(await github("repo", "view", await ghRepoOf(project), "--json", "nameWithOwner,viewerPermission"));
    if (!["ADMIN", "MAINTAIN", "WRITE"].includes(viewerPermission)) throw new Error(`gh may not write to ${nameWithOwner}`);
    return `${nameWithOwner}, where gh may write`;
  });
  await onGitHub("trusted users", async () => {
    // From the default branch on GitHub, as a run reads it.
    const remote = await github("api", "-H", "Accept: application/vnd.github.raw+json", `repos/{owner}/{repo}/contents/engineering/${LIST}`)
      .catch((error) => { if (!error.message.includes("HTTP 404")) throw error; });
    const names = remote === undefined ? await personalNames() : namesIn(remote, `engineering/${LIST}`);
    const where = remote === undefined ? "your own list" : `engineering/${LIST}`;
    return names?.length ? `${names.join(", ")}, from ${where}`
      : `note trusted users: ${names ? `${where} is empty` : "there is no list"}, so no comment reaches an agent and nobody can give a /t3 command`;
  });
}
