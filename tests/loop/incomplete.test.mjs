// A loop of an epic that somebody cancels, or that comes to its limit, in the middle of its work. The next one gets what the one before had: a
// commit that nobody can test yet, the result of a check while another one ran, and what the owner said.
import assert from "node:assert/strict";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { keepSettings } from "../support/records.mjs";
import { GATE, sandbox } from "../support/repos.mjs";
import { commands, git, records, refused, replay } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("incomplete");
after(cleanup);
process.env.TMPDIR = dir;
T3.stop = (reason) => Effect.fail(new Error(reason));
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { step } = T3;
let scenes = 0;

// `play(id, acts, input)` plays the loop `id` of an epic on the project. Its sessions do and give what `acts` says by their names. Somebody cancels it
// at the step `s.cut`, if there is one. A paused one goes on with the next call. `s.briefs`: what the sessions of the last one got.
const scene = () => {
  records.clear();
  Object.assign(commands, { on: null, threads: {}, runs: { epic: { run: { endedAt: null, status: "waiting" }, steps: [] } } });
  keepSettings("epic");
  const project = repo(`shop-${++scenes}`, { files: { "t3.json": GATE } });
  const s = { project };
  s.commit = (files) => {
    for (const [file, text] of Object.entries(files)) writeFileSync(join(project, file), text);
    git(project, "add", ".");
    git(project, "commit", "-qm", "feat: work");
  };
  s.play = async (id, acts, more = {}) => {
    T3.step = step;
    const history = s.paused?.id === id ? s.paused.history : replay();
    s.paused = undefined;
    s.briefs = {};
    const stop = (go) => (name, ...rest) => name === s.cut ? Effect.fail(new Error("cancelled")) : go(name, ...rest);
    T3.step = Object.assign(stop(history.step), { try: stop(history.step.try) });
    T3.agent = history.agent((name, { brief }) => {
      s.briefs[name] = brief;
      const said = acts[name]?.();
      if (said?.outcome) return said;
      return { outcome: "done", thread: { threadId: `${id}-${name}` }, value: name.startsWith("reviewer") ? { score: 9, findings: [], review: "good", observations: [], ...said }
        : name === "summary" ? { summary: "done" } : { status: "done", report: `report of ${name}`, requests: [], observations: [], ...said } };
    });
    records.set(`worktrees${project}`, ["epic"]);
    records.set(`children/review-loop/${id}`, { parent: "epic", id, workflow: "review-loop", key: id });
    const { begun, ...given } = more;
    const input = { project, parent: { run: "epic", key: id, tag: "m1", branch: "main", ...(begun && { begun }), epic: { id: "e", repo: "platform", working: ["platform"], platform: project, gaps: [] } },
      ...(!more.continue && { task: "Work" }), ...given };
    const said = await history.run(loop.body(input, { id })).then(({ disposition }) => disposition, ({ message }) => message);
    s.journal = history.journal;
    if (/then run t3 workflow resume \w+/.test(said)) {
      s.paused = { id, history };
      return said;
    }
    const status = said === "cancelled" ? said : "completed";
    commands.runs[id] = { run: { runId: id, workflow: "review-loop", status, endedAt: "then" }, steps: [
      ...[...history.journal.keys()].map((name) => ({ name, status: "completed", endedAt: history.ended.get(name) ?? null, ...(history.sessions.has(name) ? { kind: "agent", threadId: `${id}-${name}` } : { kind: "step" }) })),
      { name: "onEnd", kind: "step", status: "completed" }] };
    await loop.onEnd(input, { id, outcome: status }).run();
    s.cut = undefined;
    return said;
  };
  return s;
};
const scripts = (...all) => JSON.stringify({ scripts: all.map((name) => ({ name, command: "true" })) });

for (const [what, broken, whole, reason] of [
  ["half of a stand", { "t3.json": scripts("ci", "stack-up") }, { "t3.json": scripts("ci", "stack-up", "stack-down") }, /stack-up and stack-down must be defined together/],
  ["no CI command", { "t3.json": scripts() }, { "t3.json": GATE }, /No CI command for/],
  ["a budget that is no number", { "mise.toml": '[env]\nCI_BUDGET_SECONDS = "soon"\n' }, { "mise.toml": '[env]\nCI_BUDGET_SECONDS = "150"\n' }, /CI_BUDGET_SECONDS must be a positive whole number of seconds, not "soon"/],
]) for (const end of ["cancelled", "limit"]) test(`a commit with ${what} at the end of a loop (${end}) goes to the next coder, whose repair gets CI and a review`, async () => {
  const s = scene();
  if (end === "cancelled") s.cut = "gate-1";
  const first = await s.play("first", { "coder-1": () => {
    s.commit(broken);
    // The repair can be there already, and no commit has it.
    if (end === "cancelled") for (const [file, text] of Object.entries(whole)) writeFileSync(join(s.project, file), text);
  } }, { ciCycles: 1 });
  assert.match(first, end === "cancelled" ? /^cancelled$/ : /CI limit reached/);
  // One that repairs nothing gets neither CI nor a review.
  assert.match(await s.play("second", {}, { continue: "first", ciCycles: 1 }), /not passed: CI limit reached/);
  assert.match(s.briefs["coder-2"], /can't be tested\. Repair that first/);
  assert.match(s.briefs["coder-2"], reason);
  assert.ok(![...s.journal.keys()].some((name) => /^(?:ci-\d|reviewer)/.test(name)));
  assert.equal(await s.play("third", { "coder-3": () => { s.commit(whole); } }, { continue: "second", ciCycles: 1 }), "passed");
  assert.match(s.briefs["coder-3"], reason);
  assert.deepEqual([...s.journal.keys()].filter((name) => /^(?:ci|reviewer)-\d$/.test(name)), ["ci-3", "reviewer-3"]);
  assert.match(s.briefs["reviewer-3"], what.startsWith("a budget") ? /a limit of 2 minutes 30 seconds/ : /a limit of 5 minutes\./);
});

test("where Engineering Principles refuses every session at the last commit, the next loop waits for the repair of a person and goes on with it", async () => {
  const s = scene();
  commands.on = (command) => {
    if (command === "claude") return [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }];
    if (command !== "python3") return;
    return readFileSync(join(s.project, "mise.toml"), "utf8").includes('"soon"') ? refused("CI_BUDGET_SECONDS must be a positive integer in seconds") : { interfaceVersion: 1, split: [] };
  };
  s.commit({ "mise.toml": "[env]\n" });
  s.cut = "coder-1/idle";
  assert.equal(await s.play("first", { "coder-1": () => { s.commit({ "mise.toml": '[env]\nCI_BUDGET_SECONDS = "soon"\n' }); writeFileSync(join(s.project, "draft"), "work"); } }), "cancelled");
  let mended = false;
  const repair = () => {
    mended = true;
    writeFileSync(join(s.project, "mise.toml"), '[env]\nCI_BUDGET_SECONDS = "180"\n');
    git(s.project, "commit", "-qm", "fix: the budget", "mise.toml");
  };
  for (let i = 0; i < 2; i++) assert.match(await s.play("second", {}, { continue: "first" }), new RegExp(`must be a positive integer in seconds\\. No session can start in ${s.project} until somebody repairs that\\. Commit the repair there, then run t3 workflow resume second$`));
  repair();
  // The repair is theirs, and what else they do there waits for their word as before any session.
  const draft = join(s.project, "draft");
  renameSync(draft, join(dir, "draft"));
  assert.match(await s.play("second", {}, { continue: "first" }), /Put the files of the run back, then run t3 workflow resume second/);
  renameSync(join(dir, "draft"), draft);
  writeFileSync(join(s.project, "personal"), "mine");
  assert.match(await s.play("second", {}, { continue: "first" }), /Move your work away, then run t3 workflow resume second/);
  rmSync(join(s.project, "personal"));
  assert.equal(await s.play("second", { "coder-1": () => { s.commit({}); } }, { continue: "first" }), "passed");
  assert.ok(mended && s.briefs["coder-1"] && !s.briefs["coder-1"].includes("can't be tested"));
  assert.equal(git(s.project, "status", "--porcelain"), "");
  assert.equal(git(s.project, "show", "HEAD:draft"), "work");
});

test("a new loop needs a commit that can be tested, and a coder that spoils a budget gets it back", async () => {
  const s = scene();
  assert.equal(await s.play("first", { "coder-1": () => { s.commit({ "mise.toml": "[env" }); }, "coder-2": () => { s.commit({ "mise.toml": "[env]\n" }); } }), "passed");
  assert.match(s.briefs["coder-2"], /mise\.toml does not parse/);
  s.commit({ "mise.toml": "[env" });
  assert.match(await s.play("next", {}), /mise\.toml does not parse/);
  assert.deepEqual(Object.keys(s.briefs), []);
});

test("the result of a check reaches the next loop though somebody cancels this one during the next check", async () => {
  const s = scene();
  s.cut = "check-1-2";
  assert.equal(await s.play("first", { "coder-1": () => ({ checks: [{ command: "echo bad-header; exit 7", why: "the header" }, { command: "true", why: "a second look" }] }) }), "cancelled");
  assert.equal(await s.play("second", {}, { continue: "first" }), "passed");
  assert.match(s.briefs["coder-2"], /echo bad-header; exit 7[^]*exit 7 after \d+ seconds[^]*check\.log/);
  assert.doesNotMatch(s.briefs["coder-2"], /a second look/);
});

test("a reviewer that takes over from an invalid one gets what the owner said to go on", async () => {
  const s = scene();
  T3.ask = () => Effect.succeed({ value: { choice: "again", reason: "Reject any export without a header." } });
  assert.equal(await s.play("first", {
    "reviewer-1": () => ({ outcome: "failed", reason: "the agent could not be started: no seat" }),
    "reviewer-1-again": () => ({ outcome: "failed", reason: "the agent's result did not fit: score", thread: { threadId: "first-reviewer-1-again" } }),
  }), "passed");
  for (const name of ["reviewer-1-again", "reviewer-1-fresh", "summary"]) assert.match(s.briefs[name], /Reject any export without a header/, name);
});

test("the reason of a stop reaches the summary and the next loop", async () => {
  for (const failing of [false, true]) {
    const s = scene();
    T3.ask = () => Effect.succeed({ value: { choice: "stop", reason: "Use CSV only." } });
    assert.match(await s.play("first", { "coder-1": () => failing ? { outcome: "failed", reason: "the agent could not be started: no seat" } : { status: "blocked", question: "Which format?" } }), /^the owner ended the run/);
    if (!failing) assert.match(s.briefs.summary, /Use CSV only/);
    assert.equal(await s.play("second", {}, { continue: "first" }), "passed");
    assert.ok(Object.values(s.briefs).every((brief) => brief.includes("Use CSV only.")));
  }
});

test("what the owner says stays with the run also where somebody cancels it at the look whether the failed session has stopped", async () => {
  const s = scene();
  T3.ask = () => Effect.succeed({ value: { choice: "again", reason: "Only use local fixtures." } });
  s.cut = "coder-1/attempt-1/stopped";
  assert.equal(await s.play("first", { "coder-1": () => ({ outcome: "failed", reason: "the agent timed out", thread: { threadId: "first-coder-1" } }) }), "cancelled");
  assert.equal(await s.play("second", {}, { continue: "first" }), "passed");
  for (const name of ["coder-2", "reviewer-2", "summary"]) assert.match(s.briefs[name] ?? s.briefs[name.replace("2", "1")], /Only use local fixtures/, name);
});

test("what the owner says to go on after a failed session reaches each later attempt, the reviewer and the next loop", async () => {
  const s = scene();
  const failed = () => ({ outcome: "failed", reason: "the agent could not be started: no seat" });
  const words = ["Use the local fixture.", ""];
  T3.ask = () => Effect.sync(() => ({ value: { choice: "again", reason: words.shift() } }));
  assert.equal(await s.play("first", { "coder-1": failed, "coder-1-again": failed }), "passed");
  for (const name of ["coder-1-again", "coder-1-again-2", "reviewer-1", "summary"]) assert.match(s.briefs[name], /Use the local fixture/, name);
  assert.equal(s.briefs["coder-1-again-2"].split("The owner: ").length, 2);
  words.push("Use the other one.");
  s.cut = "coder-2-again/checkout";
  assert.equal(await s.play("second", { "coder-2": failed }, { continue: "first", task: "More" }), "cancelled");
  assert.equal(await s.play("third", {}, { continue: "second" }), "passed");
  assert.match(s.briefs["coder-3"], /Use the local fixture[^]*Use the other one/);
});

test("the instructions to recover earlier work reach the first coder that starts, also in the loop after one whose coder never did", async () => {
  const s = scene();
  const { play } = s;
  s.play = (id, acts, more = {}) => play(id, acts, { ...more, begun: "The stash 0123456 has the draft." });
  T3.ask = () => Effect.succeed({ value: { choice: "stop", reason: "Later." } });
  assert.match(await s.play("first", { "coder-1": () => ({ outcome: "failed", reason: "the agent could not be started: no seat" }) }), /owner ended the run/);
  assert.equal(await s.play("second", {}, { continue: "first" }), "passed");
  const [first] = Object.keys(s.briefs);
  assert.match(s.briefs[first], /The stash 0123456 has the draft[^]*git stash apply --index <stash>/);
});
