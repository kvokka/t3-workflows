// The scene of a program of one repository: its project and origin, the played GitHub, and the loop that builds its milestone.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fakeGitHub } from "./github.mjs";
import { sandbox } from "./repos.mjs";
import { commands, fakeStart, git, records, replay } from "./runtime.mjs";
import { toolPath } from "../../workflows/src/engine/tools.mjs";

Object.assign(T3, { stop: (reason) => Effect.fail(new Error(reason)), subject: () => Effect.void });
const { default: program } = await import("../../workflows/program.mjs");
const { inspectPair } = await import("../../workflows/src/evidence/comparison.mjs");

const { dir, repo, cleanup } = sandbox("program");
export { cleanup, dir };
process.env.TMPDIR = dir;
// The owner opens T3 at another address than it listens at.
mkdirSync(join(dir, ".config/t3-workflows"), { recursive: true });
writeFileSync(join(dir, ".config/t3-workflows/settings.toml"), '[owner]\nt3_url = "https://t3.example.org/"\n');
export const run = { id: "abcd1234" };
export const branch = "program/abcd1234";
commands.runs[run.id] = { steps: [] };
const { GIT_CONFIG_GLOBAL } = process.env;
let scenarios = 0;

// A program of one repository whose milestone is planned as `plan` says, built, merged and closed; the close leaves an
// unreviewed commit on the local branch. `lost`: the reply to the start of the next run. `pair`: the build has a
// comparison. `scripts`: more of the project's. `pushes` counts the workflow's own.
export const product = ({ ci = "true", plan = {}, lost, pair, scripts = {} } = {}) => {
  process.env.GIT_CONFIG_GLOBAL = GIT_CONFIG_GLOBAL;
  records.clear();
  const name = `shop${++scenarios}`;
  const project = repo(name, { files: { "t3.json": JSON.stringify({ scripts: Object.entries({ ci, ...scripts }).map(([name, command]) => ({ name, command })) }) }, origin: true });
  const hub = fakeGitHub(`https://github.com/o/${name}`);
  const issue = hub.issue(`${hub.url}/issues/1`, { title: "Export" }).url;
  const p = { project, origin: `${project}.git`, hub, issue, runs: [], pushes: 0, history: replay() };
  p.said = () => hub.issues.get(issue).comments.map((c) => c.body);
  p.input = { project, issue, goal: "Export", planReviewers: [] };
  p.play = (more, id = run) => p.history.run(program.body({ ...p.input, ...more }, id));
  commands.on = (file, args) => {
    if (file === "git" && args[0] === "push" && !args.includes("--dry-run")) p.pushes++;
    return args.includes(toolPath("usage.mjs")) ? "Usage" : undefined;
  };
  hub.on = (args, go) => {
    if (args[1] === "close") {
      assert.equal(git(p.origin, "rev-parse", branch), p.accepted);
      git(p.worktree, "commit", "--allow-empty", "-qm", "unreviewed");
    }
    return go();
  };
  T3.agent = p.history.agent(() => ({ outcome: "done", value: { done: false, title: "Export", task: "Export", note: "", ...plan } }));
  T3.runs = () => Effect.succeed(p.runs);
  T3.start = fakeStart(async ({ name }, input, { key }) => {
    if (name === "program") {
      assert.equal(key, "abcd1234/m2/abcd1234");
      p.runs.push({ id: "next", workflow: name, status: "running", key, endedAt: null });
      if (lost) throw new Error("lost reply");
      return { runId: "next" };
    }
    assert.equal(name, "review-loop");
    const { worktree } = Object.assign(p, { worktree: input.worktree });
    git(worktree, "commit", "--allow-empty", "-qm", "reviewed");
    p.accepted = git(worktree, "rev-parse", "HEAD");
    const base = git(worktree, "rev-parse", "HEAD~");
    records.set("run-results/build", { disposition: "passed", outcome: "reviewed", worktree, score: 10, head: p.accepted,
      branch: git(worktree, "branch", "--show-current"), summary: "",
      ...(pair && { comparison: await inspectPair(dir, { base, head: p.accepted, format: "txt", description: "Export adds headers" }, base, p.accepted).run() }) });
    p.runs.push({ id: "build", title: "Built", workflow: name, status: "completed", key, endedAt: "now" });
    return { runId: "build" };
  });
  return p;
};
export const placeOf = (p) => join(dir, ".t3/worktrees", basename(p.project), "program-abcd1234");
// What the run says where it pauses or ends, for one milestone.
export const tried = (p) => p.play({ milestones: 1 }).then(assert.fail, ({ message }) => message);
