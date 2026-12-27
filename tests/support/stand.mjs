// The stand of a program's milestone, for the tests of its check (`checkOf`) and of what becomes of it (`settle`). Each
// test gets a product of its own with its stack scripts, GitHub and T3 played, and a journal it can replay.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fakeGitHub } from "./github.mjs";
import { GATE, mapOf, provenTo, sandbox } from "./repos.mjs";
import { commands, fakeStart, git, records, replay } from "./runtime.mjs";

const { tree } = await import("../../workflows/src/git/tree.mjs");
const { checkOf } = await import("../../workflows/src/program/stand.mjs");
const { settle } = await import("../../workflows/src/program/merge.mjs");
const { MAP } = await import("../../workflows/src/project/platform.mjs");
const { readPrompts } = await import("../../workflows/src/sessions/prompts.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");
const prompts = await readPrompts("program", ["qa", "e2e", "e2e-red", "stand-red"], "English").run();
const settings = settingsFrom("", "settings.toml");

export const URL = "https://github.com/o/shop";
export const ISSUE = `${URL}/issues/1`;
export const PROGRAM = "program/p";
// What the plan asks QA for, and checks of it in the given states, each with the evidence `stand` leaves.
export const scenarios = [{ id: "export", action: "Export orders" }];
export const states = (...all) => all.map((state) => ({ id: "export", expected: "A file", state, seen: "s",
  ...(state === "blocked" ? { shot: "", bytes: 0 } : { shot: "export.txt", bytes: 4 }) }));
// Stack scripts of a stand that comes up and goes down.
export const UP = { "stack-up": "true", "stack-down": "true" };

// The product `o/shop` with the given members, on its program's branch, which is on origin too. Fields of the result:
// - `dir`: HOME of the test. `root`: the checkout of the platform, where its milestones are built. `repos`: those of
//   the members. `git(...args)`, `commit(file, text)` and `scripts(all)`: Git in the platform, and its stack scripts
//   replaced.
// - `hub`: GitHub. `journal`: the steps that settled. `restart()`: what follows is a new pass of the run over them.
// - `milestone(n, plan, scripts)`: the context and the build's result of milestone `n`, built with these stack scripts.
//   It begins a run of its own.
// - `check({ c, stored }, build, from)` and `settle({ c }, end, answer, more)`: one after the other they are one pass, in
//   which no step may have the name of another. `answer(spec, name, details)` is the owner's choice, null none.
// A scenario sets `loops`: by the name of its step, what a review loop does. It gives whether the loop passed, or
// fields of its result. It also sets `qa` (the checks of QA, or a function `(folder, name)` for them, which finds
// `export.txt` written) with its `report`. It also sets `before` and `after` (by the name of a step, what happens
// around its body). It reads the inputs of the loops in `started` and the briefs of the sessions in `briefs`.
export const stand = (t, { members = [] } = {}) => {
  const { dir, repo, cleanup } = sandbox("stand");
  t.after(cleanup);
  records.clear();
  Object.assign(commands, { on: null, threads: {}, runs: {} });
  const files = members.length ? { [MAP]: mapOf(...members) } : {};
  const root = repo("shop", { branch: PROGRAM, files, origin: true });
  const repos = Object.fromEntries(members.map((name) => [name, repo(name, { branch: PROGRAM, files: { "t3.json": GATE }, origin: true })]));
  const places = { platform: root, ...repos };
  for (const path of Object.values(places)) provenTo(path, PROGRAM);
  const bases = Object.fromEntries(Object.entries(places).map(([name, path]) => [name, git(path, "rev-parse", "HEAD")]));
  const history = replay();
  const s = { dir, root, repos, hub: fakeGitHub(URL), journal: history.journal, restart: () => { history.run(Effect.void); },
    loops: {}, qa: states("pass"), report: "What a user gets", before: {}, after: {}, started: {}, briefs: {} };

  const around = (run) => (name, options, body) => run(name, options, Effect.gen(function* () {
    s.before[name]?.();
    const value = yield* body;
    s.after[name]?.();
    return value;
  }));
  T3.step = Object.assign(around(T3.step), { try: around(T3.step.try) });
  const runs = [];
  T3.runs = ({ workflow }) => Effect.succeed(runs.filter((r) => r.workflow === workflow).reverse());
  T3.start = fakeStart(async ({ name: workflow }, input, { key }) => {
    const id = key.split("/").at(-1);
    assert.ok(s.loops[id], `unexpected run ${id}`);
    s.started[id] = input;
    const result = s.loops[id]();
    const at = { branch: s.git("branch", "--show-current"), head: s.git("rev-parse", "HEAD") };
    const { status = "completed", ...fields } = typeof result === "object" ? result : {};
    records.set(`run-results/${id}`, { disposition: result ? "passed" : "stopped", outcome: "its end", score: null, summary: `Report of ${id}`,
      worktree: input.worktree, ...at, left: await tree(root).run(), ...fields });
    runs.push({ id, key, workflow, title: id, status, endedAt: "then" });
    commands.runs[id] = { run: { runId: id, workflow, status, endedAt: "then" }, steps: [{ name: "onEnd", kind: "step", status: "completed" }] };
    return { runId: id };
  });
  T3.agent = history.agent((name, { brief }) => {
    assert.ok(!(name in s.briefs), `${name} ran twice`);
    s.briefs[name] = brief;
    const folder = /file under `([^`]+)`/.exec(brief)[1];
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "export.txt"), "CSV\n");
    return { outcome: "done", value: { checks: typeof s.qa === "function" ? s.qa(folder, name) : s.qa, report: s.report } };
  });

  s.git = (...args) => git(root, ...args);
  s.commit = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
    s.git("add", "--", file);
    s.git("commit", "-qm", file);
    return s.git("rev-parse", "HEAD");
  };
  s.scripts = (all) => s.commit("t3.json", JSON.stringify({ scripts: Object.entries(all).map(([name, command]) => ({ name, command })) }));
  s.milestone = (n, plan, scripts) => {
    history.journal.clear();
    s.restart();
    const branch = `milestone/p-m${n}`;
    for (const path of Object.values(places)) {
      git(path, "switch", "-q", PROGRAM);
      git(path, "switch", "-qc", branch);
    }
    s.scripts({ ci: `echo milestone ${n}`, ...scripts });
    const ticket = s.hub.issue(`${URL}/issues/${n + 1}`, { parent: ISSUE, viewerDidAuthor: true, body: `<!-- t3 program p m${n} -->` }).url;
    return {
      c: { endIfClosed: () => Effect.void, input: { project: root }, run: { id: `run${n}` }, settings, id: "p", branch: PROGRAM, n, m: `m${n}`, headline: "Shop", issue: ISSUE, ticket,
        setup: { places, repos, bases, heads: bases, loop: !members.length, left: null }, milestone: { title: "Export", task: "Export the orders", ...plan },
        prompts, shows: [], heads: [], where: "" },
      stored: { disposition: "passed", outcome: "built", branch, summary: "Orders are exported",
        repos: Object.entries(places).map(([repo, path]) => ({ repo, path, worktree: path, head: git(path, "rev-parse", "HEAD") })) },
    };
  };
  s.check = ({ c, stored }, build, from) => checkOf(c, { runId: "built" }, stored, build, from).run();
  // As program.mjs hands the outcome of the check on.
  s.settle = ({ c }, end, answer = (spec) => assert.fail(`unexpected question: ${spec.title}`), more) => {
    const { failed, blocked, stored } = end;
    const fell = stored.disposition === "passed" && (failed || blocked !== null);
    return settle({
      ...c, ...end, changes: end.next.changes, fell, passed: stored.disposition === "passed" && !fell, round: 0, outcome: "its outcome",
      publish: () => Effect.succeed(""), endIfClosed: () => Effect.void, status: () => Effect.void, end: (reason) => Effect.succeed({ choice: "stop", reason }),
      unready: () => Effect.succeed([]), asking: (name, spec, details) => Effect.sync(() => {
        const choice = answer(spec, name, details);
        return choice && { value: typeof choice === "string" ? { choice } : choice };
      }),
      ...more,
    }).run();
  };
  // The program's branch in the platform.
  s.merged = () => s.git("rev-parse", PROGRAM);
  return s;
};
