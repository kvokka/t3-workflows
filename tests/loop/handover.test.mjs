// What a loop has seen of its worktree once stays required. T3 can lose the result of the step that saw it, and a person can take a file away
// before the step runs again. A session can fail, and the next one goes on.
import assert from "node:assert/strict";
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { wordKey } from "../support/records.mjs";
import { GATE, sandbox } from "../support/repos.mjs";
import { commands, git, records, refused, replay } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("handover");
after(cleanup);
process.env.TMPDIR = dir;
T3.stop = (reason) => Effect.fail(new Error(`stopped: ${reason}`));
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { lastWord } = await import("../../workflows/src/runs/checkouts.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { step } = T3, { now } = Date;
let scenes = 0;
afterEach(() => { Object.assign(commands, { on: null, threads: {}, runs: {} }); Date.now = now; });

// A loop whose sessions do what `acts` says by their names. The played T3 has it as the run `id`.
const scene = ({ acts = {}, ci = "true", checks, input = {} } = {}) => {
  T3.step = step;
  records.clear();
  const id = `hand${++scenes}`, history = replay();
  const project = repo(`shop-${scenes}`, { files: { "t3.json": GATE } });
  const s = { id, history, project, at: (name) => join(project, name), sessions: [] };
  T3.agent = history.agent((name) => {
    s.sessions.push(name);
    const said = acts[name]?.(s);
    if (said?.outcome) return said;
    return { outcome: "done", thread: { threadId: name }, value: name.startsWith("reviewer") ? { score: 9, findings: [], review: "good", observations: [] }
      : name === "summary" ? { summary: "done" } : { status: "done", report: "done", observations: [], ...(checks && name === "coder-1" && { checks }), ...said } };
  });
  s.play = () => history.run(loop.body({ project, task: "Work", ci, ...input }, { id }));
  return s;
};
const wordOn = async ({ project }) => { const { time: _, repo: __, ...word } = await lastWord(project, "main").run(); return word; };
const put = (name) => ({ at }) => { writeFileSync(at(name), "work"); };
const commit = ({ project }) => { git(project, "add", "."); git(project, "commit", "-qm", "feat: work"); };

for (const [name, file, options] of [
  ["coder-1/left", "draft", { acts: { "coder-1": put("draft"), "coder-2": commit } }],
  ["ci-1", "output", { ci: 'test -e "$HOME/ran" || { touch "$HOME/ran"; echo made > output; }', acts: { "coder-2": commit } }],
  ["check-1-1", "output", { checks: [{ command: "echo made > output", why: "try" }], acts: { "coder-2": commit } }],
  ["summary/left", "late", { acts: { summary: put("late") } }],
]) test(`a file that the loop saw at ${name} is required once more after T3 lost that result, though somebody took it away`, async () => {
  rmSync(join(dir, "ran"), { force: true });
  const s = scene(options);
  const lose = (go) => (at, ...rest) => Effect.flatMap(go(at, ...rest), (value) => at === name ? Effect.sync(() => {
    s.history.journal.delete(at);
    throw new Error("the server stopped");
  }) : Effect.succeed(value));
  T3.step = Object.assign(lose(T3.step), { try: lose(T3.step.try) });
  await assert.rejects(s.play(), /the server stopped/);
  await setTimeout(20); // the clock of a file system ticks every few milliseconds
  renameSync(s.at(file), join(dir, file));
  Date.now = () => now() + 60_000;
  T3.step = s.history.step;
  await assert.rejects(s.play(), new RegExp(`Put the files of the run back, then run t3 workflow resume ${s.id}`));
  renameSync(join(dir, file), s.at(file));
  const said = await s.play().then(({ disposition }) => disposition, ({ message }) => message);
  assert.match(said, name === "summary/left" ? /the tree changed after the gate/ : /^passed$/);
});

test("a loop starts no other coder where one left another branch, or where a script took commits of the run away", async () => {
  const aside = ({ project }) => { git(project, "switch", "-qc", "aside"); return { status: "blocked", question: "Which colour?" }; };
  const lost = ({ project }) => { git(project, "commit", "-q", "--allow-empty", "-m", "feat: base"); };
  for (const [says, options, sessions] of [
    [/not passed: Expected main, found aside/, { acts: { "coder-1": aside } }, ["coder-1", "summary"]],
    [/not passed: HEAD \w+ in \S+ does not descend from /, { before: lost, ci: "git reset -q --hard HEAD~", checks: [{ command: "echo checked >>checks", why: "try" }] }, ["coder-1", "summary"]],
  ]) {
    const s = scene(options);
    options.before?.(s);
    T3.ask = () => assert.fail("the owner is asked");
    await assert.rejects(s.play(), says);
    assert.deepEqual([s.sessions, existsSync(s.at("checks"))], [sessions, false]);
  }
});

test("a coder can ask in the middle of a rebase, and the next one ends that", async () => {
  const s = scene({ acts: {
    "coder-1": ({ project, at }) => {
      for (const [branch, text] of [["aside", "one"], ["main", "two"]]) {
        git(project, "switch", "-q", ...(branch === "aside" ? ["-c", branch] : [branch]));
        writeFileSync(at("colour"), text);
        commit({ project });
      }
      assert.throws(() => git(project, "rebase", "-q", "aside"), /could not apply/);
      return { status: "blocked", question: "Which colour?" };
    },
    "coder-2": ({ project, at }) => {
      writeFileSync(at("colour"), "two");
      git(project, "add", "colour");
      git(project, "-c", "core.editor=true", "rebase", "--continue");
    },
  } });
  T3.ask = () => Effect.succeed({ value: { choice: "answer", reason: "two" } });
  assert.equal((await s.play()).disposition, "passed");
  assert.equal(git(s.project, "branch", "--show-current"), "main");
});

test("the draft of an earlier coder is still required after a session that failed and that nobody could look at", async () => {
  const s = scene({ acts: {
    "coder-1": (s) => { put("draft")(s); return { status: "ci" }; },
    "coder-2": () => ({ outcome: "failed", reason: "the agent timed out", thread: { threadId: "coder-2" } }),
    "coder-2-again": commit,
  } });
  let lost = true;
  commands.threads["coder-2"] = () => lost ? refused("no answer") : { threadId: "coder-2", status: "failed", activeRunId: null, updatedAt: new Date(Date.now() - 6000).toISOString() };
  T3.ask = () => Effect.sync(() => {
    lost = false;
    renameSync(s.at("draft"), join(dir, "draft"));
    return { value: { choice: "again" } };
  });
  await assert.rejects(s.play(), /The session coder-2 ended at \S+, and a part of the work that the run had left uncommitted in \S+ before is gone or changed/);
  assert.deepEqual(s.sessions, ["coder-1", "coder-2"]);
  renameSync(join(dir, "draft"), s.at("draft"));
  T3.ask = () => Effect.succeed({ value: { choice: "again" } }); // T3 gives the same answer again
  // The file has a new time by that, so the person also says that it is the one of the run.
  const { message } = await s.play().then(assert.fail, (cause) => cause);
  records.set(/draft in \S+ is newer.* first run t3 workflow store set '(accepted\/[^']+)' true$/.exec(message)[1], true);
  assert.equal((await s.play()).disposition, "passed");
  assert.deepEqual(s.sessions, ["coder-1", "coder-2", "coder-2-again", "reviewer-2", "summary"]);
});

test("a commit of another file between two attempts of a coder hides no draft that is gone", async () => {
  const s = scene({ acts: {
    "coder-1": (s) => { put("draft")(s); return { status: "ci" }; },
    "coder-2": () => ({ outcome: "failed", reason: "the agent could not be started: no seat" }),
    "coder-2-again": commit,
  } });
  T3.ask = () => Effect.succeed({ value: { choice: "again" } });
  const mend = (go) => (name, ...rest) => name === "coder-2-again/checkout" ? Effect.andThen(Effect.sync(() => {
    T3.step = s.history.step;
    renameSync(s.at("draft"), join(dir, "draft"));
    writeFileSync(s.at("guide"), "mended");
    git(s.project, "add", "guide");
    git(s.project, "commit", "-qm", "docs: mend");
  }), go(name, ...rest)) : go(name, ...rest);
  T3.step = Object.assign(mend(T3.step), { try: T3.step.try });
  await assert.rejects(s.play(), new RegExp(`Put the files of the run back, then run t3 workflow resume ${s.id}`));
  renameSync(join(dir, "draft"), s.at("draft"));
  assert.equal((await s.play()).disposition, "passed");
  // Their commit of the draft itself takes it over.
  assert.deepEqual(s.sessions, ["coder-1", "coder-2", "coder-2-again", "reviewer-2", "summary"]);
});

test("a commit of the text in the index alone hides no text of the folder that is gone, which the next coder waits for", async () => {
  const [half, whole] = ["staged", "staged and more"];
  const s = scene({ acts: {
    "coder-1": ({ project, at }) => { writeFileSync(at("price"), half); git(project, "add", "price"); writeFileSync(at("price"), whole); return { status: "ci" }; },
    "coder-2": () => ({ outcome: "failed", reason: "the agent could not be started: no seat" }),
  } });
  T3.ask = () => Effect.sync(() => {
    git(s.project, "restore", "price");
    git(s.project, "commit", "-qm", "feat: set a price");
    return { value: { choice: "again" } };
  });
  await assert.rejects(s.play(), new RegExp(`Put the files of the run back, then run t3 workflow resume ${s.id}\\. If the run can go on without them, first run `));
  assert.deepEqual(s.sessions, ["coder-1", "coder-2"]);
  writeFileSync(s.at("price"), whole);
  git(s.project, "commit", "-qam", "feat: set the rest");
  T3.ask = () => Effect.succeed({ value: { choice: "again" } });
  assert.equal((await s.play()).disposition, "passed");
  assert.equal(git(s.project, "show", "HEAD:price"), whole);
});

for (const [what, text, more] of [["of that text alone", "staged and more"], ["and an edit of the other text", "another", /, changed since\..* Move your work away/], ["and then of the other one, beside a later edit,", "another", /, changed since\..* Move your work away/],
  ["and another file", "staged and more", /with 2 uncommitted paths/]])
  test(`the next coder ${more ? "waits for a person" : "goes on"} after a commit of the text in the index ${what}, while the folder has a text of its own`, async () => {
    const s = scene({ acts: {
      "coder-1": ({ project, at }) => { writeFileSync(at("price"), "staged"); git(project, "add", "price"); writeFileSync(at("price"), "staged and more"); return { status: "ci" }; },
      "coder-2": () => ({ outcome: "failed", reason: "the agent could not be started: no seat" }),
      "coder-2-again": commit,
    } });
    T3.ask = () => Effect.sync(() => {
      git(s.project, "commit", "-qm", "feat: set a price");
      if (what.includes("then")) git(s.project, "commit", "-qam", "feat: set the rest");
      writeFileSync(s.at("price"), text);
      if (what.includes("file")) writeFileSync(s.at("personal"), "mine");
      return { value: { choice: "again" } };
    });
    if (more) return void await assert.rejects(s.play(), more);
    assert.equal((await s.play()).disposition, "passed");
    assert.equal(git(s.project, "show", "HEAD:price"), text);
  });

test("a summary after a coder that nobody could look at starts only once a person has taken their own work away", async () => {
  const s = scene({ acts: {
    "coder-1": (s) => { put("draft")(s); return { status: "ci" }; },
    "coder-2": () => ({ outcome: "failed", reason: "the agent timed out", thread: { threadId: "coder-2" } }),
  } });
  commands.threads["coder-2"] = () => refused("no answer");
  T3.ask = () => Effect.promise(async () => {
    const updatedAt = new Date(Date.now() - 5000).toISOString();
    commands.threads["coder-2"] = { threadId: "coder-2", status: "failed", activeRunId: null, updatedAt };
    await setTimeout(20); // the clock of a file system ticks every few milliseconds
    commands.runs[s.id] = { run: { runId: s.id, workflow: "review-loop", status: "running", endedAt: null }, steps: [{ name: "coder-2", kind: "agent", status: "failed", threadId: "coder-2" }] };
    writeFileSync(s.at("personal"), "mine");
    return { value: { choice: "stop" } };
  });
  await assert.rejects(s.play(), new RegExp(`The run ${s.id} was cut short at \\S+, and personal in \\S+ is newer\\. Move your work away, then run t3 workflow resume ${s.id}`));
  assert.ok(!s.sessions.includes("summary"));
  rmSync(s.at("personal"));
  T3.ask = () => Effect.succeed({ value: { choice: "stop" } });
  await assert.rejects(s.play(), /stopped: the owner ended the run/);
  assert.deepEqual(s.sessions, ["coder-1", "coder-2", "summary"]);
  assert.equal(records.get(`run-results/${s.id}`).left.dirty, 1);
});

test("a coder whose thread somebody deletes after the run has seen it stop keeps no question from its answer", async () => {
  const s = scene({ acts: { "coder-1": (s) => { put("draft")(s); return { outcome: "failed", reason: "the agent timed out", thread: { threadId: "coder-1" } }; } } });
  T3.ask = () => Effect.sync(() => {
    commands.threads["coder-1"] = () => refused("no such thread");
    return { value: { choice: "stop" } };
  });
  await assert.rejects(s.play(), /stopped: the owner ended the run/);
  assert.ok(s.history.journal.has("coder-1/attempt-1/stopped"));
});

test("what a summary left is the last word on the worktree", async () => {
  const s = scene({ acts: { summary: put("late") } });
  await assert.rejects(s.play(), /the tree changed after the gate/);
  assert.deepEqual(await wordOn(s), { run: s.id, at: await tree(s.project).run() });
});

test("a loop whose setup lost its result waits for a person who has switched the branch since", async () => {
  const s = scene();
  const lose = (go) => (name, ...rest) => Effect.flatMap(go(name, ...rest), (value) => name === "setup" ? Effect.sync(() => {
    s.history.journal.delete(name);
    throw new Error("the server stopped");
  }) : Effect.succeed(value));
  T3.step = Object.assign(lose(T3.step), { try: lose(T3.step.try) });
  await assert.rejects(s.play(), /the server stopped/);
  git(s.project, "switch", "-qc", "personal");
  T3.step = s.history.step;
  await assert.rejects(s.play(), new RegExp(`found personal at \\w+ .*switch back to main, then run t3 workflow resume ${s.id}`));
  git(s.project, "switch", "-q", "main");
  assert.equal((await s.play()).disposition, "passed");
});

test("a loop hands on what a person gave to it right before its end", async () => {
  const s = scene({ ci: "echo made > output; exit 3", input: { ciCycles: 1 } });
  const before = (go) => (name, ...rest) => name === "end-tree" ? Effect.andThen(Effect.sync(() => { T3.step = s.history.step; rmSync(s.at("output")); }), go(name, ...rest)) : go(name, ...rest);
  T3.step = Object.assign(before(T3.step), { try: T3.step.try });
  const { message } = await s.play().then(assert.fail, (cause) => cause);
  records.set(/Put the files of the run back.* first run t3 workflow store set '(accepted\/[^']+)' true$/.exec(message)[1], true);
  await assert.rejects(s.play(), /CI limit reached/);
  assert.deepEqual(await wordOn(s), { run: s.id, at: { ...(await tree(s.project).run()), dirty: 0 } });
});

test("a loop knows the worktree from its setup on, and says who has it while a script or a session works there", async () => {
  const seen = [];
  const look = (s, name) => seen.push([name, records.get(wordKey(s.project))]);
  const s = scene({ ci: "echo made > output; exit 3", acts: { "coder-1": (s) => look(s, "coder-1"), summary: (s) => look(s, "summary") }, input: { ciCycles: 1 } });
  const clean = await tree(s.project).run();
  commands.on = (file, args) => { if (file === "sh" && args.includes("echo made > output; exit 3")) look(s, "ci-1"); };
  await assert.rejects(s.play(), /CI limit reached/);
  const dirty = await tree(s.project).run();
  assert.equal(dirty.dirty, 1);
  assert.deepEqual(seen.map(([name, { at, writer }]) => [name, writer, at]), [["coder-1", "coder-1", clean], ["ci-1", "ci-1", clean], ["summary", "summary", dirty]]);
});

test("the loop after two cancelled ones needs what the second one had found", async () => {
  // The first one stopped after its session, before it had looked at the draft. The second one found it, and somebody cancelled that too.
  const s = scene();
  const cut = async (run, more) => {
    records.set(`review-loop/runs/${run}`, { task: "Work", base: git(s.project, "rev-parse", "HEAD"), branch: "main", worktree: s.project, common: join(s.project, ".git"),
      history: [], gaps: [], evidence: [], feedback: "", answers: [], round: 1 });
    records.set(wordKey(s.project), { run, ...more });
    commands.runs[run] = { run: { runId: run, workflow: "review-loop", status: "cancelled", endedAt: "then" }, steps: [{ name: "coder-1", kind: "agent", status: "completed", threadId: "coder-1", endedAt: "then" },
      { name: "coder-1/idle", kind: "step", status: "completed" }, { name: "onEnd", kind: "step", status: "completed" }] };
  };
  const { keepSettings } = await import("../support/records.mjs");
  await cut("first", { at: await tree(s.project).run(), writer: "coder-1" });
  put("draft")(s);
  records.set(`worktrees${s.project}`, ["epic"]);
  records.set("children/review-loop/job", { parent: "epic", id: s.id, workflow: "review-loop", key: "job" });
  commands.runs.epic = { run: { endedAt: null, status: "waiting" }, steps: [] };
  keepSettings("epic");
  const parent = { run: "epic", key: "job", tag: "m1", branch: "main", epic: { id: "e", repo: "platform", working: ["platform"], platform: s.project, gaps: [] } };
  // T3 has no result of the setup.
  const { step: journalled } = T3;
  T3.step = Object.assign((name, ...rest) => name === "setup" ? Effect.andThen(journalled(name, ...rest), Effect.fail(new Error("cancelled"))) : journalled(name, ...rest), { try: journalled.try });
  await assert.rejects(s.history.run(loop.body({ project: s.project, parent, continue: "first" }, { id: s.id })), /cancelled/);
  commands.runs[s.id] = { run: { runId: s.id, workflow: "review-loop", status: "cancelled", endedAt: "then" }, steps: [{ name: "onEnd", kind: "step", status: "completed" }] };
  assert.deepEqual(await wordOn(s), { run: s.id, at: await tree(s.project).run() });
});
