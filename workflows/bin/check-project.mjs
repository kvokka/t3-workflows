// Whether a run can start in a project, before it costs anything.
//
//   node bin/check-project.mjs [--workflow review-loop|epic|program] [--base <ref>] [--goal <file>]
//
// Run it in the main checkout or a worktree of the project. It reads files, Git, T3 and GitHub, and changes nothing.
// Each line says `ok`, `note` (it works, with this effect) or `fail` (what is missing and how to get it).
// Exit code 0: a run can start. 1: something is missing. 2: wrong arguments.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parse } from "smol-toml";
import { commitOf, git, stateOf, TREE_STATUS, worktreesIn } from "../src/git/read.mjs";
import { budgetsIn } from "../src/project/budgets.mjs";
import { checkRoadmap, goalFile } from "../src/project/goal.mjs";
import { membersAt, nameOf, PLATFORM } from "../src/project/platform.mjs";
import { checkPresets, connectedTo, NOT_INSTALLED } from "../src/project/principles.mjs";
import { gateIn, scriptsIn } from "../src/project/scripts.mjs";
import { configHome, loadSettings, settingsPath } from "../src/settings/file.mjs";

const WORKFLOWS = ["review-loop", "epic", "program"];
const TRUSTED = "trusted-users.toml";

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
const [{ path: project }] = await worktreesIn(process.cwd()).catch((error) => {
  console.error(`Run this in a Git checkout of the project. ${error.message}`);
  process.exit(1);
});

await check("settings", async () => {
  const { roles, instances } = await loadSettings();
  const file = settingsPath().replace(homedir(), "~");
  const source = existsSync(settingsPath()) ? file : `the defaults, without a file at ${file}`;
  return `${source}, coder ${roles.coder.model} on ${instances[roles.coder.client]}, reviewer ${roles.reviewer.model} on ${instances[roles.reviewer.client]}`;
});

const projects = { [PLATFORM]: project };
if (workflow !== "review-loop")
  await check("repositories", async () => {
    const { members } = await membersAt(project, base, { required: workflow === "epic" });
    for (const [name, { path }] of Object.entries(members)) projects[name] = path;
    const names = Object.keys(members);
    return names.length ? `${names.join(", ")} in local copies` : "only this one, so a review loop builds each milestone";
  });

for (const [name, path] of Object.entries(projects)) {
  await check(`${name} commit`, async () => {
    const head = await commitOf(path, base);
    const { dirty } = stateOf(await git(path, TREE_STATUS), path);
    const lines = [`${head} in ${path}`];
    if (dirty) lines.push(`note ${name}: ${dirty} uncommitted paths stay out of the run` + (workflow === "review-loop" ? ". A loop in this checkout refuses to start until they are committed or stashed" : ""));
    return lines;
  });
  await check(`${name} CI`, async () => {
    const commit = await commitOf(path, base);
    const { ci, test } = await budgetsIn(path);
    return `\`${await gateIn(path, commit)}\` within ${ci} seconds, one test within ${test}`;
  });
  await check(`${name} in T3`, async () => {
    await run("t3", ["thread", "list", "--project", path, "--json"], path).catch((error) => {
      throw new Error(`${error.message.replace(/\.$/, "")}. Start the T3 server, and register the project with: t3 project add '${path}'`);
    });
    return "registered";
  });
  if (name !== PLATFORM)
    await check(`${name} laws`, async () => await connectedTo(path, await commitOf(path, base), project)
      ? "connected to the platform"
      : `note ${name}: .engineering-principles.toml names no platform and platformPath, so its sessions do not get the shared laws`);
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
// An epic without an issue reaches no GitHub, so what is missing there is a note for it.
const onGitHub = (what, body) => check(what, async () => {
  try {
    return await body();
  } catch (error) {
    if (workflow !== "epic") throw error;
    return `note ${what}: ${error.message}. An epic with an issue needs this, one without does not`;
  }
});
if (workflow !== "review-loop") {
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
    const remote = await run("gh", ["api", "-H", "Accept: application/vnd.github.raw+json", `repos/{owner}/{repo}/contents/engineering/${TRUSTED}`], project)
      .catch((error) => { if (!error.message.includes("HTTP 404")) throw error; });
    const source = remote ?? await readFile(join(configHome(), "engineering-principles", TRUSTED), "utf8").catch(() => undefined);
    const names = source === undefined ? [] : parse(source).github ?? [];
    if (!Array.isArray(names)) throw new Error(`github in ${TRUSTED} must be a list of usernames`);
    const where = remote === undefined ? "your own list" : `engineering/${TRUSTED}`;
    return names.length ? `${names.join(", ")}, from ${where}` : "note trusted users: there is no list, so no comment reaches an agent and nobody can give a /t3 command";
  });
}
