// The stand of a program's milestone for lib/program-stand*.test.mjs: a disposable repository with its own stack
// scripts, with GitHub and T3 played. A scenario sets in `play` what its loops do, what QA gives and which step is cut.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commands, fakeAgent, fakeStart, fakeStep, records } from "./runtime.mjs";
import { sandbox } from "./repos.mjs";

// GitHub, played: a milestone is a sub-issue of the program's issue, closed with its record as its last comment.
export const ISSUE = "https://github.com/o/product/issues/1";
const said = {}; // each issue's comments
export const closed = {}; // the reason each milestone's issue was closed with
commands.gh = (args) => {
  const [kind, verb, issue] = args;
  if (kind === "repo") return "https://github.com/o/product";
  if (verb === "comment") return (said[issue] ??= []).push({ body: args.at(-1), viewerDidAuthor: true }), "comment";
  if (verb === "close") return closed[issue] = args.at(-1), "";
  const url = args.find((a) => a.startsWith("url=")).slice(4);
  const milestones = Object.entries(closed).map(([url, reason]) => ({
    url, viewerDidAuthor: true, state: "CLOSED", stateReason: reason === "completed" ? "COMPLETED" : "NOT_PLANNED",
    body: `<!-- t3 program p m${url.split("/m").at(-1)} -->`, comments: { nodes: (said[url] ?? []).slice(-1) },
  }));
  return { data: { resource: { comments: { nodes: said[url] ?? [], pageInfo: { hasNextPage: false } }, subIssues: { nodes: milestones } } } };
};

export let steps = new Set(); // the names of a run's steps, each used once
// What a scenario plays: a loop by its step (what it does in the repository, and whether it passes), the checks QA
// gives, the step that runs out of time, and what happens before a step.
export const play = { loops: {}, qa: [], cut: undefined, beforeStep: undefined };
const step = (name, _options, body) => Effect.promise(() => {
  assert.ok(!steps.has(name), `two steps ${name}`);
  steps.add(name);
  play.beforeStep?.(name);
  return name === play.cut ? { said: "timeout", code: 124, timedOut: true, tail: "time limit" } : body.exit();
});
export let brief;
const built = [{ id: "b4", key: "p/m4", workflow: "review-loop" }]; // the runs that built the program's milestones
export let started = {}; // the input each was started with
Object.assign(T3, {
  step: fakeStep(step),
  agent: fakeAgent((_, session) => {
    brief = session.brief;
    const folder = /file under `([^`]+)`/.exec(brief)[1];
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "export.txt"), "CSV\n");
    return { outcome: "done", value: { checks: play.qa, report: "" } };
  }),
  runs: ({ workflow }) => Effect.succeed(built.filter((r) => r.workflow === workflow).reverse()),
  start: fakeStart(({ name: workflow }, input, { key }) => {
    const name = key.split("/").at(-1);
    started[name] = input;
    built.push({ id: name, key, workflow, title: name, status: "completed", endedAt: "then" });
    const passed = play.loops[name]();
    records.set(`run-results/${name}`, {
      disposition: passed ? "passed" : "stopped", outcome: "its end", score: null, summary: `Report from ${name}`,
      worktree: input.worktree, branch: git("branch", "--show-current"), head: name === "e2e-write-12" ? "other" : git("rev-parse", "HEAD"),
    });
    return { runId: name };
  }),
});
const { checkOf } = await import("../../workflows/src/program/stand.mjs");

export const scenarios = [{ id: "export", action: "Export orders" }];
export const states = (...all) => all.map((state) => ({ id: "export", expected: "e", state, seen: "s", bytes: state === "blocked" ? 0 : 4, shot: state === "blocked" ? "" : "export.txt" }));
export const { dir: tmp, cleanup } = sandbox("program-stand");
export const root = join(tmp, "o", "product");
mkdirSync(root, { recursive: true });
const { readPrompts } = await import("../../workflows/src/sessions/prompts.mjs");
const { qa: qaPrompt } = await readPrompts("program", ["qa"]).run();
Object.assign(process.env, { TMPDIR: tmp, HOME: tmp, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" });
export const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
export const commit = (file, text) => (writeFileSync(join(root, file), text), git("add", "-A"), git("commit", "-qm", file), git("rev-parse", "HEAD"));
export const scripts = (all) => commit("t3.json", JSON.stringify({ scripts: Object.entries({ ci: "true", ...all }).map(([name, command]) => ({ name, command })) }));
export const id = tmp.split("-").at(-1); // names the files the stands leave in the temporary folder
// A run's context for milestone `n`, its branch checked out with the stack scripts `all`, and the build it ended with.
export const run = (n, milestone, all) => {
  steps = new Set();
  started = {};
  git("switch", "-q", "program/p");
  git("switch", "-qc", `milestone/${id}-m${n}`);
  const head = scripts({ ...all, m: `${n}` });
  const prompts = { qa: qaPrompt, e2e: "", "e2e-red": "", "stand-red": "" };
  const c = { input: { root }, run: { id: `run${n}` }, id: "p", branch: "program/p", n, m: `m${n}`, headline: "h", issue: ISSUE, ticket: `${ISSUE}/m${n}`, setup: { places: { root }, repos: {} }, milestone: { title: "t", task: "", ...milestone }, prompts, shows: [], heads: [] };
  return { c, stored: { disposition: "passed", outcome: "built", branch: `milestone/${id}-m${n}`, repos: [{ repo: "root", path: root, worktree: root, head }], summary: "" } };
};
export const check = ({ c, stored }, build) => checkOf(c, { runId: "b" }, stored, build).run();
git("init", "-q", "-b", "program/p");
git("init", "-q", "--bare", root + ".git");
git("remote", "add", "origin", root + ".git");
records.set("program/p/bases", { root: { path: ".", head: commit("f", "0") } });
