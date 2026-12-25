// Whether a run can start in a project, before it costs anything.
//
//   node bin/check-project.mjs [--workflow review-loop|epic|program] [--base <ref>] [--goal <file>]
//
// For a review loop run it in the checkout the loop works in. For the others run it in the platform repository: they start
// from its main checkout. It reads files, Git, T3 and GitHub, and changes nothing.
// Each line says `ok`, `note` (it works, with this effect) or `fail` (what is missing and how to get it).
// Exit code 0: a run can start. 1: something is missing. 2: wrong arguments.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { commitOf, git, stateOf, TREE_STATUS, worktreesIn } from "../src/git/read.mjs";
import { budgetsIn } from "../src/project/budgets.mjs";
import { checkRoadmap, goalFile } from "../src/project/goal.mjs";
import { authorIn, checkPrograms, checkPush } from "../src/project/host.mjs";
import { membersAt, nameOf, PLATFORM } from "../src/project/platform.mjs";
import { checkPresets, connectedTo, NOT_INSTALLED } from "../src/project/principles.mjs";
import { gateIn, scriptsIn } from "../src/project/scripts.mjs";
import { loadSettings, settingsPath } from "../src/settings/file.mjs";
import { checkInstances } from "../src/settings/instances.mjs";
import { LIST, namesIn, personalNames } from "../src/settings/trusted-users.mjs";

const WORKFLOWS = ["review-loop", "epic", "program"];
const OVERVIEW = "engineering/docs/platform/"; // where the prompts of `epic` send the sessions that plan

const options = () => {
  const string = { type: "string" };
  try {
    const { values } = parseArgs({ options: { workflow: { ...string, default: "review-loop" }, base: { ...string, default: "HEAD" }, goal: string } });
    if (!WORKFLOWS.includes(values.workflow)) throw new Error(`--workflow must be one of ${WORKFLOWS.join(", ")}`);
    if (values.goal !== undefined && values.workflow !== "program") throw new Error("--goal belongs to --workflow program");
    return values;
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
};

const run = (file, args, cwd) => new Promise((done, fail) => {
  execFile(file, args, { cwd, timeout: 60_000, maxBuffer: 16 << 20 }, (error, stdout, stderr) =>
    error ? fail(new Error(error.code === "ENOENT" ? `${file} is not on PATH` : (stderr || stdout || error.message).trim().split("\n")[0])) : done(stdout));
});

// Every check runs, and its failure is one line of the report.
const check = async (what, body) => {
  try {
    const said = await body();
    for (const line of [said].flat()) console.log(line.startsWith("note ") ? line : `ok   ${what}: ${line}`);
    return true;
  } catch (error) {
    process.exitCode = 1;
    console.log(`fail ${what}: ${error.message}`);
    return false;
  }
};

const { workflow, base, goal } = options();
const alone = workflow === "review-loop";
// T3 knows a project by its main checkout. A loop works in this one.
const [main, here] = await worktreesIn(process.cwd())
  .then(async ([{ path }]) => [path, (await git(process.cwd(), ["rev-parse", "--show-toplevel"])).trim()])
  .catch((error) => {
    console.error(`Run this in a Git checkout of the project. ${error.message}`);
    process.exit(1);
  });
const project = alone ? here : main;
let identity;

await check("settings", async () => {
  const { roles, instances, commands } = await loadSettings();
  ({ identity } = commands);
  await checkInstances(instances, Object.values(roles));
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

await check("programs", async () => (await checkPrograms({ github: workflow === "program", identity })).join(", "));

const projects = { [PLATFORM]: project };
if (!alone)
  await check("repositories", async () => {
    const { members } = await membersAt(project, base, { required: workflow === "epic" });
    for (const [name, { path }] of Object.entries(members)) projects[name] = path;
    const names = Object.keys(members);
    if (!names.length) return "only this one, so a review loop builds each milestone";
    const lines = [`${names.join(", ")} in local copies`];
    if (!(await git(project, ["ls-tree", "-r", "--name-only", await commitOf(project, base), "--", OVERVIEW])).trim())
      lines.push(`note repositories: ${OVERVIEW} holds no page, so the sessions that plan know the repositories by name alone`);
    return lines;
  });

for (const [name, path] of Object.entries(projects)) {
  await check(`${name} commit`, async () => {
    const head = await commitOf(path, base);
    const { dirty } = stateOf(await git(path, TREE_STATUS), path);
    const lines = [`${head} in ${path}`];
    if (dirty) lines.push(`note ${name}: ${dirty} uncommitted paths stay out of the run` + (alone ? ". A loop in this checkout refuses to start until they are committed or stashed" : ""));
    return lines;
  });
  await check(`${name} CI`, async () => {
    const commit = await commitOf(path, base);
    const { ci, test } = await budgetsIn(path);
    return `\`${await gateIn(path, commit)}\` within ${ci} seconds, one test within ${test}`;
  });
  await check(`${name} author`, () => authorIn(path));
  if (!alone) await onGitHub(`${name} push`, async () => { await checkPush(path); return "its origin lets Git push"; });
  await check(`${name} in T3`, async () => {
    const registered = name === PLATFORM ? main : path;
    await run("t3", ["thread", "list", "--project", registered, "--json"], path).catch((error) => {
      throw new Error(`${error.message.replace(/\.$/, "")}. Start the T3 server, and register the project with: t3 project add '${registered}'`);
    });
    return "registered";
  });
  if (name !== PLATFORM)
    await check(`${name} laws`, async () => {
      await checkPresets(path, ["coder"]);
      return await connectedTo(path, await commitOf(path, base), project) ? "connected to the platform"
        : `note ${name}: .engineering-principles.toml names no platform and platformPath, so its sessions do not get the shared laws`;
    });
}
await check("laws", async () => {
  const said = await checkPresets(project, ["coder", "utility"]);
  return said === NOT_INSTALLED ? `note laws: ${said}` : said;
});

if (workflow === "program") {
  await check("plan", async () => {
    const commit = await commitOf(project, base);
    await checkRoadmap(project, commit, goal);
    if (goal === undefined) return "the goal is a text";
    const found = await goalFile(project, goal, commit);
    if (!found?.text?.trim()) throw new Error(`${goal} is no file with text at ${commit}. Commit the goal first`);
    return `the goal is ${found.file}`;
  });
  await check("stand", async () => (await scriptsIn(project, await commitOf(project, base))).some(({ name }) => name === "stack-up")
    ? "stack-up and stack-down" : "note stand: t3.json has no stack-up, so a milestone that asks for QA or end-to-end tests counts as not checked until one adds it");
}
if (!alone) {
  await onGitHub("GitHub", async () => {
    const { nameWithOwner, viewerPermission } = JSON.parse(await run("gh", ["repo", "view", "--json", "nameWithOwner,viewerPermission"], project));
    if (!["ADMIN", "MAINTAIN", "WRITE"].includes(viewerPermission)) throw new Error(`gh may not write to ${nameWithOwner}`);
    const origin = nameOf(await git(project, ["remote", "get-url", "origin"]));
    const lines = [`${nameWithOwner}, where gh may write`];
    if (origin.toLowerCase() !== nameWithOwner.toLowerCase())
      lines.push(`note GitHub: the run pushes to ${origin}, its origin, and opens pull requests in ${nameWithOwner}. Choose the repository of gh with: gh repo set-default`);
    return lines;
  });
  await onGitHub("trusted users", async () => {
    // From the default branch on GitHub, as a run reads it.
    const remote = await run("gh", ["api", "-H", "Accept: application/vnd.github.raw+json", `repos/{owner}/{repo}/contents/engineering/${LIST}`], project)
      .catch((error) => { if (!error.message.includes("HTTP 404")) throw error; });
    const names = remote === undefined ? await personalNames() : namesIn(remote, `engineering/${LIST}`);
    const where = remote === undefined ? "your own list" : `engineering/${LIST}`;
    return names?.length ? `${names.join(", ")}, from ${where}`
      : `note trusted users: ${names ? `${where} is empty` : "there is no list"}, so no comment reaches an agent and nobody can give a /t3 command`;
  });
}
