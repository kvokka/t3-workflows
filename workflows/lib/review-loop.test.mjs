// Exercise the whole loop with scripted agents, CI, worktree snapshots and owner answers.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { threadShow, fakeAgent, assertReviewBrief, fakeStep, git, records, validate } from "./test-runtime.mjs";

const root = mkdtempSync(join(tmpdir(), "loop-"));
const tmp = process.env.TMPDIR;
process.env.HOME = process.env.TMPDIR = root;
const project = join(root, "o", "paint");
mkdirSync(project, { recursive: true });
git(project, "init", "-qb", "main");
let previous;
const writeGate = (command) => {
  if (command === previous) return;
  writeFileSync(join(project, "t3.json"), JSON.stringify({ scripts: [{ name: "ci", command }] }));
  git(project, "add", "t3.json");
  git(project, "commit", "-qm", "test: update gate");
  previous = command;
};
const blocked = { status: "blocked", question: "Which colour?", report: "", observations: [] };
const done = { status: "done", report: "ready", observations: [] };
const feedback = { ...done, status: "ci", report: "check the palette" };
const pass = { score: 9, findings: [], review: "", observations: [] };
const low = { ...pass, score: 8 };
const bug = { ...pass, findings: [{ weight: "blocking", text: "wrong colour" }] };
const clean = { branch: "main", head: "h", dirty: 0 };
const green = { ...clean, ci: "check", phase: "ci", stable: true, code: 0, timedOut: false, seconds: 1, log: "ci.log", excerpt: "", previous: [] };
const red = { ...green, code: 1, excerpt: "bad brush" };
const { step } = T3;
let slot;
T3.within = (pool, { limit }, body) => Effect.gen(function* () {
  assert.equal(slot, undefined);
  assert.equal(limit, pool === "project-ci" ? 2 : 4);
  slot = pool;
  return yield* Effect.ensuring(body, Effect.sync(() => { slot = undefined; }));
});
T3.ask = () => Effect.sync(() => {
  assert.equal(slot, undefined);
  return owner.shift();
});
T3.stop = (reason) => Effect.succeed(reason);

let owner, briefs, sessions, steps, calls, corrections;
T3.step = fakeStep((name, options, body) => {
  if (/^(ci|checks)-\d+$/.test(name)) {
    assert.equal(slot, "project-ci");
    calls.push(name);
  }
  if (name.includes("/diagnosis-")) return Effect.succeed({ dead: false, details: "invalid output" });
  if (steps[name] instanceof Error) return Effect.fail(steps[name]);
  if (name in steps) return Effect.succeed(steps[name]);
  if (name.endsWith("/checkout")) return Effect.succeed(null);
  if (/^(ready|confirm|tree)-/.test(name)) return Effect.succeed(clean);
  if (/^ci-\d+$/.test(name)) return Effect.succeed({ ...green, ci: steps.override ?? JSON.parse(readFileSync(join(project, "t3.json"))).scripts[0].command });
  if (name.startsWith("hints-")) return Effect.succeed({ outcome: "done", value: { shown: 0, invalidated: 0, hints: [] } });
  return step(name, options, body);
});
T3.agent = fakeAgent((name, { brief, model, thread, returns }) => {
  assert.equal(slot, "loop-session");
  calls.push(name);
  assert.ok(brief.length <= 120_000, `${name}: ${brief.length}`);
  briefs[name] = brief;
  if (name === "summary" && typeof sessions.summary === "function") return sessions.summary();
  if (name === "summary") return sessions.summary ?? { outcome: "done", value: "the summary" };
  if (thread) {
    assert.equal(thread.threadId, name.split("-again")[0]);
    assert.equal(model, undefined);
    assert.doesNotMatch(brief, /paint it/);
  } else assert.deepEqual(model, name.startsWith("coder-")
    ? { instanceId: "codex-coder", model: "gpt-6.3-astra", options: [{ id: "reasoningEffort", value: "high" }] }
    : { instanceId: "claude-coder", model: "claude-fable-5-2", options: [{ id: "effort", value: "high" }] });
  if (!thread && name.startsWith("reviewer-")) {
    const saved = /^Read the complete instructions and evidence in `([^`]+)`/.exec(brief);
    assertReviewBrief(saved ? readFileSync(saved[1], "utf8") : brief);
  }
  assert.equal("checks" in returns.fields, name.startsWith("coder-"));
  assert.ok(name in sessions, `unexpected session ${name}`);
  const session = sessions[name];
  if (session?.outcome === "failed") return session;
  if (typeof session === "function") return { outcome: "done", value: session() };
  if (!session) return { outcome: "failed", reason: "the agent did not return a result: its turn ended with none accepted" };
  // A turn can correct earlier submissions before its final answer.
  if (!Array.isArray(session)) return { outcome: "done", value: session };
  for (const value of session.slice(0, -1)) {
    const problem = validate(returns, value, { onExcessProperty: "error" });
    if (problem === true) return { outcome: "done", value };
    corrections.push(problem);
  }
  return { outcome: "done", value: session.at(-1) };
});
const { execFile } = childProcess;
mock.method(childProcess, "execFile", (file, args, opts, done) => {
  if (threadShow(file, args)) return execFile(file, args, opts, done);
  assert.equal(file, "git");
  assert.equal(opts.cwd, project);
  assert.ok(args.includes("--porcelain=v2"));
  const { head, branch, dirty } = steps["end-tree"];
  done(null, `# branch.oid ${head}\n# branch.head ${branch}\n${dirty ? "? edit" : ""}`, "");
});
syncBuiltinESMExports();
const loop = (await import("../review-loop.mjs")).default;
const { Kept, keptKey } = await import("./review-loop-continue.mjs");
const saved = T3.store.entry(keptKey("loop-test"), Kept);
const setup = { base: "b", branch: "main", worktree: project, project, common: join(project, ".git") };
const run = (agents, results = {}, input = {}) => {
  writeGate("check");
  briefs = {};
  calls = [];
  corrections = [];
  sessions = agents;
  steps = {
    setup: { outcome: "done", value: setup },
    budgets: { outcome: "done", value: { ci: 900, test: 20 } },
    "end-head": clean.head, override: input.ci,
    "end-tree": clean,
    ...results,
  };
  return loop.body({ project, task: "paint it", ...input }, { id: "loop-test" }).run();
};

try {
  // The coder edits the candidate after setup. Let the loop read the resulting project file.
  const changeGate = (command) => () => {
    writeGate(command);
    return done;
  };
  await run({ "coder-1": changeGate("new gate"), "reviewer-1": pass });
  assert.match(briefs["coder-1"], /`check`/);
  assert.match(briefs["reviewer-1"], /new gate/);
  await run({ "coder-1": changeGate(""), "reviewer-1": pass }, {}, { ci: "one-off" });
  assert.match(briefs["reviewer-1"], /one-off/);
  assert.match(await run({ "coder-1": changeGate("") }, {}, { ciCycles: 1 }), /t3\.json:.*nonblank command/);
  assert.deepEqual(calls, ["coder-1", "summary"]);
  owner = [{ value: { choice: "answer", reason: "paint it blue" } }, null];
  const ended = await run({ "coder-1": blocked, "coder-2": blocked, "coder-3": done, "reviewer-3": bug }, {}, { reviews: 1 });
  assert.deepEqual(calls, ["coder-1", "coder-2", "coder-3", "ci-3", "reviewer-3", "summary"]);
  assert.match(briefs["coder-1"], /create_goal.*targeted tests only/s);
  assert.doesNotMatch(briefs["coder-1"], /Never run tests/);
  assert.match(briefs["coder-3"], /paint it blue.*the owner left it unanswered: decide it yourself/s);
  assert.match(ended, /review limit reached.*blocking findings/);

  // Green feedback on the final allowed CI cycle still permits confirmation and review.
  const confirm = { "coder-1": feedback, "coder-2": done, "reviewer-2": pass };
  const result = await run(confirm, { "ci-1": { ...green, seconds: 1200 } }, { ciCycles: 1 });
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "reviewer-2", "summary"]);
  assert.match(briefs["coder-2"], /targeted tests only.*check the palette.*20 minutes total including lock waits \(command limit 15 minutes\)/s);
  assert.doesNotMatch(briefs["coder-2"], /stopped it at its budget/);
  assert.equal(result.ciCycles, 1);
  assert.equal(result.reviews, 1);

  // A fresh gate takes precedence over green feedback. A standalone override stays fixed.
  const replaced = { ...confirm, "coder-2": changeGate("new gate") };
  assert.equal((await run(replaced)).ciCycles, 2);
  assert.match(briefs["reviewer-2"], /new gate/);
  assert.equal((await run(replaced, {}, { ci: "one-off" })).ciCycles, 1);
  assert.match(briefs["reviewer-2"], /one-off/);

  // The coder can ask for checks on a checkpoint. A confirmation reuses its logs exactly once.
  const requestCheck = { command: "mix", why: "blend" };
  const checkedMix = { ...requestCheck, ...clean, code: 0, stable: true, timedOut: false, seconds: 2, log: "mix.log", excerpt: "palette trace" };
  await run({ ...confirm, "coder-1": { ...feedback, checks: [requestCheck] } }, { "checks-1": [checkedMix] });
  assert.deepEqual(calls, ["coder-1", "ci-1", "checks-1", "coder-2", "reviewer-2", "summary"]);
  const brief = briefs["reviewer-2"];
  assert.match(brief, /check the palette.*ready/s);
  assert.match(brief, /Round 1.*confirmed in round 2/s);
  for (const log of ["ci.log", "mix.log"]) assert.equal(brief.split(log).length, 2);
  assert.match(brief, /blend.*At h, exit 0.*mix\.log/s);
  assert.doesNotMatch(brief, /palette trace/);
  assert.match(briefs["coder-2"], /palette trace/);

  // Only coder requests can start checks. Older results keep their revision and path without old log excerpts.
  const incoming = [{ ...bug, checks: [requestCheck] }, bug];
  await run({
    "coder-1": { ...done, checks: [requestCheck] }, "reviewer-1": incoming, "coder-2": done, "reviewer-2": pass,
  }, { "checks-1": [checkedMix], "ci-1": { ...green, log: "first.log" } });
  assert.match(corrections[0], /excess property.*"checks"/s);
  assert.deepEqual(calls, ["coder-1", "ci-1", "checks-1", "reviewer-1", "coder-2", "ci-2", "reviewer-2", "summary"]);
  assert.match(briefs["reviewer-2"], /Earlier cycles.*first\.log.*mix\.log/s);
  assert.doesNotMatch(briefs["reviewer-2"], /palette trace/);
  const kept = (await saved.get.run()).value;
  await run({ "coder-3": done, "reviewer-3": pass },
    { inherit: { outcome: "done", value: { ...kept, ended: "passed" } } }, { continue: "previous" });
  assert.match(briefs["reviewer-3"], /Earlier cycles.*first\.log.*mix\.log/s);
  assert.doesNotMatch(briefs["reviewer-3"], /palette trace/);

  // A cancelled first CI or unanswered question leaves the just-finished report in the store.
  for (const waiting of [false, true]) {
    owner = [];
    const original = T3.ask;
    if (waiting) T3.ask = () => Effect.fail(new Error("cancelled at question"));
    await assert.rejects(run({ "coder-1": waiting ? { ...blocked, report: "progress" } : feedback },
      { "ci-1": new Error("cancelled during CI") }), /cancelled/);
    T3.ask = original;
    const checkpoint = (await saved.get.run()).value;
    assert.equal(checkpoint.round, 1);
    assert.match(checkpoint.history[0], waiting ? /progress.*Which colour/s : /check the palette/);
    await run({ "coder-2": done, "reviewer-2": pass }, { inherit: { outcome: "done", value: { ...checkpoint, ended: "cancelled" } } }, { continue: "previous" });
    assert.ok(calls.includes("ci-2"));
    assert.ok(briefs["coder-2"].includes(checkpoint.history[0]));
  }

  // A new run never takes credit for a previous attempt, even if the SHA is unchanged.
  const resume = async (ended) => {
    const snapshot = (await saved.get.run()).value;
    await run({ "coder-2": done, "reviewer-2": pass }, { inherit: { outcome: "done", value: { ...snapshot, ended } } },
      { continue: "previous", task: "try another brush" });
    assert.deepEqual(calls, ["coder-2", "ci-2", "reviewer-2", "summary"]);
    assert.match(briefs["coder-2"], /Previous attempt only/);
    return briefs["coder-2"];
  };
  for (const phase of ["ci", "ci-fix"]) {
    const failed = { ...red, phase, fix: "tidy", stable: false, dirty: 2, log: "failed.log", excerpt: "long".repeat(4000) + "bad brush" };
    await run({ "coder-1": feedback }, { "gate-1": { outcome: "done", value: { ci: "check", fix: "tidy" } }, "ci-1": failed }, { ciCycles: 1 });
    const brief = await resume("stopped");
    assert.match(brief, new RegExp(phase + " .*exited 1.*at h, with 2 uncommitted paths.*failed.log.*bad brush", "s"));
    assert.doesNotMatch(brief, /(?:long){1000}/);
  }
  await assert.rejects(run({ "coder-1": { ...feedback, checks: [requestCheck] } },
    { "ci-1": red, "checks-1": new Error("cancelled during checks") }), /cancelled during checks/);
  assert.match(await resume("cancelled"), /exited 1.*ci.log.*bad brush/s);
  await assert.rejects(run({
    "coder-1": { ...done, report: "changed paint" },
    "reviewer-1": () => { throw new Error("cancelled during review"); },
  }), /cancelled during review/);
  const resumed = await resume("cancelled");
  assert.match(resumed, /changed paint/);
  assert.match(resumed, /exited 0.*at h,.*ci.log/s);
  await run(confirm, { "ci-1": { ...green, dirty: 1, stable: false }, "ready-1": { ...clean, head: "moved", dirty: 2 } });
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "ci-2", "reviewer-2", "summary"]);
  assert.match(briefs["coder-2"], /1 uncommitted paths.*After checks: moved, 2 uncommitted paths/s);

  const long = { command: "mix".repeat(3000), why: "blend".repeat(3000) };
  const stale = "obsolete".repeat(990);
  await run({ "coder-3": { ...done, checks: [long] }, "reviewer-3": pass }, {
    inherit: { outcome: "done", value: { ...kept, ended: "passed", evidence: [stale, "latest.log"] } },
    "checks-3": [{ ...checkedMix, ...long, stable: false, unreadable: true, excerpt: "no such file" }],
  }, { continue: "previous" });
  assert.match(briefs["reviewer-3"], /At h \(tree dirty or changed\).*mix\.log.*no such file.*latest\.log/s);
  assert.doesNotMatch(briefs["reviewer-3"], /obsolete|(?:mix|blend){100}/);
  assert.ok((await saved.get.run()).value.evidence.join("\n\n").length <= 8000);

  const moved = { ...clean, head: "new" };
  await run(confirm, { "ci-1": { ...green, seconds: 600 }, "confirm-2": moved, "ci-2": { ...green, ...moved },
    "ready-2": moved, "tree-2": moved, "end-tree": moved });
  assert.match(briefs["coder-1"], /targeted tests only/);
  assert.match(briefs["coder-2"], /targeted tests only.*10 minutes/s);
  assert.ok(calls.includes("ci-2"));
  assert.match(briefs["reviewer-2"], /at new.*Earlier cycles.*at h,/s);

  await run(confirm, { "ci-1": { ...red, log: "failed.log" } });
  assert.match(briefs["reviewer-2"], /Earlier cycles.*exited 1.*failed\.log/s);
  assert.doesNotMatch(briefs["reviewer-2"], /bad brush/);

  // Red cycles never buy a review. They spend the same budget before and after a review.
  const coders = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`coder-${i + 1}`, done]));
  const reds = {};
  for (let i = 1; i <= 15; i++) {
    reds[`ci-${i}`] = { ...red, head: `attempt-${i}` };
    reds[`ready-${i}`] = { ...clean, head: `attempt-${i}` };
  }
  assert.match(await run(coders, reds), /CI limit reached.*15\/15.*0\/3/);
  assert.match(briefs["coder-2"], /targeted tests only.*bad brush/s);
  const repeated = Object.entries(briefs).filter(([name]) => name.startsWith("coder-"))
    .map(([, brief]) => brief.match(/### Round \d+, coder: done/g)?.length ?? 0);
  assert.deepEqual(repeated, [0, ...Array(14).fill(1)]);
  assert.match(briefs["coder-15"], /review-loop\/runs\/loop-test.*Round 14, coder: done.*bad brush/s);
  assert.equal((await saved.get.run()).value.history.length, 15);
  assert.equal(briefs.summary.match(/### Round \d+, coder: done/g).length, 15);
  const badGate = { outcome: "failed", reason: "missing CI" };
  assert.match(await run(coders, { "gate-1": badGate, "gate-2": badGate, "gate-tree-1": clean, "gate-tree-2": clean }),
    /no progress.*gate.*2\/15/);
  assert.deepEqual(calls, ["coder-1", "coder-2", "summary"]);
  assert.match(await run({ "coder-1": done, "reviewer-1": bug, "coder-2": done }, { "ci-2": red }, { ciCycles: 2 }),
    /CI limit reached.*1\/3/);
  assert.match(briefs["coder-2"], /wrong colour/);

  // CI retries leave outstanding review items and the owner's instructions in every handoff.
  owner = [{ value: { choice: "answer", reason: "avoid cyan" } }];
  await run({
    "coder-1": blocked, "coder-2": done,
    "reviewer-2": { ...bug, findings: [...bug.findings, { weight: "blocking", text: "missing label" }] },
    "coder-3": { ...done, report: "older patch" }, "coder-4": feedback, "coder-5": done, "reviewer-5": pass,
  }, { "ci-3": { ...red, excerpt: "bad colour" }, "ci-4": red });
  assert.match(briefs["coder-5"], /wrong colour.*missing label.*check the palette.*avoid cyan.*bad brush/s);
  assert.doesNotMatch(briefs["coder-5"], /older patch/);
  assert.match(briefs["reviewer-5"], /wrong colour.*missing label.*older patch.*check the palette.*avoid cyan/s);

  const suggestion = { ...low, findings: [{ weight: "desirable", text: "name the palette" }] };
  const one = { ciCycles: 1, reviews: 1 };
  const checked = (review) => run({ "coder-1": done, "reviewer-1": review }, {}, one);
  const suggested = await run({ "coder-1": done, "reviewer-1": suggestion });
  assert.deepEqual([suggested.ciCycles, suggested.reviews, suggested.score], [1, 1, 8]);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1", "summary"]);
  assert.deepEqual(corrections, []);
  assert.match(suggested.outcome, /^passed/);
  assert.match(briefs["reviewer-1"], /0–3.*4–6.*7–8.*9.*10/s);
  assert.match(await checked(null), /no valid result.*reviewer-1/);
  assert.equal(records.get("run-results/loop-test").disposition, "stopped");
  assert.equal(records.get("run-results/loop-test").score, null);
  assert.match(await checked({ ...bug, score: 10 }), /blocking findings/);
  assert.equal(records.get("run-results/loop-test").score, 10);

  for (const state of [
    { "ready-1": moved }, { "ready-1": { ...clean, dirty: 1 } },
    { "ci-1": { ...green, stable: false } }, { "ci-1": { ...green, timedOut: true } },
  ]) assert.match(await run({ "coder-1": done }, state, { ciCycles: 1 }), /CI limit reached/);
  assert.match(await run({ "coder-1": done, "reviewer-1": pass }, { "tree-1": moved }, { reviews: 1 }), /HEAD moved/);
  assert.match(await run({}, {}, { reviews: 0 }), /positive integers/);

  await checked([{ ...pass, score: 11 }, { ...bug, findings: [{ weight: "blocking", text: " " }] }, pass]);
  assert.match(corrections[0], /score must be a number/);
  assert.match(corrections[1], /findings must have text/);
  await run({ "coder-1": [{ ...blocked, question: " " }, done], "reviewer-1": pass }, {}, one);
  assert.match(corrections[0], /blocked requires a meaningful question/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1", "summary"]);
  owner = [{ value: { choice: "again" } }];
  await run({ "coder-1": { ...blocked, question: " " }, "coder-1-again": done, "reviewer-1": pass }, {}, one);
  assert.match(briefs["coder-1-again"], /blocked requires a meaningful question/);
  assert.deepEqual(owner, []);
  for (const at of [moved, { ...clean, dirty: 1 }, { ...clean, branch: "different" }]) {
    const changed = await run({ "coder-1": done, "reviewer-1": pass, summary: () => {
      steps["end-tree"] = at;
      return { outcome: "done", value: "summary changed the tree" };
    } });
    assert.match(changed, /^not passed: the tree changed/);
    assert.doesNotMatch(briefs.summary, /ended: passed/);
    const stored = records.get("run-results/loop-test");
    assert.equal(stored.disposition, "stopped");
    assert.equal(stored.head, at.head);
    assert.equal(stored.branch, at.branch);
    assert.equal(changed, `${stored.outcome}. The work is in ${project}, on ${at.branch}, at ${at.head}.`);
  }

  // A request arrives after the first board read. A reply on the same candidate keeps even the last green CI.
  const { board: rows, declare, unseen } = await import("./requests.mjs");
  const epic = { id: "art", repo: "paint", rules: "", gaps: [], rulesRoot: project, rootHead: "root-sha", rulesStamp: "policy", working: ["paint", "client", "palette"] };
  const pending = { to: "paint", id: "swatches", need: "list", why: "selector" };
  const late = { "board-1": { said: "empty", rows: [] } };
  const handoffDone = { ...done, requests: [] };
  // Only a clean first pass under an epic can hand the reports straight to its final author.
  const child = { epic, waited: { run: "parent", key: "child", tag: "art" } };
  const linked = { "handoff/0": true };
  const simple = {
    "coder-1": { ...handoffDone, report: "For the owner: chose cyan. Verified shades in test.log" },
    "reviewer-1": { ...suggestion, review: "Unverified: printing" },
  };
  const direct = await run(simple, linked, child);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1"]);
  assert.match(direct.summary, /run=loop-test.*at h with root root-sha.*chose cyan.*test.log.*8\/10.*name the palette.*Unverified: printing/s);
  assert.equal((await saved.get.run()).value.summarized, undefined);
  assert.match(await run(simple, { ...linked, "end-tree": moved }, child), /tree changed/);
  assert.equal(records.get("run-results/loop-test").summary, null);
  for (const change of [{ process: ["missing evidence"] }, { report: "long".repeat(750) }]) {
    await run({ ...simple, "coder-1": { ...handoffDone, ...change } }, linked, child);
    assert.ok(calls.includes("summary"));
  }
  owner = [{ value: { choice: "answer", reason: "keep blue" } }];
  await run({ "coder-1": { ...blocked, requests: [] }, "coder-2": handoffDone, "reviewer-2": pass }, linked, child);
  assert.match(briefs.summary, /keep blue/);

  const refused = { ...handoffDone, answers: [{ from: "client", id: "swatches", status: "refused", note: "Use the palette" }] };
  const reply = async (results = {}, ciCycles = 1, answer = refused) => {
    records.delete("epic/art/board");
    await declare("art", "client", [pending], [], []).run();
    return run({ "coder-1": handoffDone, "coder-2": answer, "reviewer-2": pass }, { ...late, ...results }, { epic, ciCycles });
  };
  assert.equal((await reply()).ciCycles, 1);
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "reviewer-2", "summary"]);
  assert.match(briefs["coder-2"], /Answer the requests.*swatches/);
  assert.match(briefs["reviewer-2"], /refused: Use the palette/);
  assert.equal(briefs["reviewer-2"].split("ci.log").length, 2);
  assert.match(await reply({}, 1, handoffDone), /reply limit reached.*swatches/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "summary"]);
  for (const results of [
    { "confirm-2": { ...clean, dirty: 1 } }, { "confirm-2": moved },
    { "gate-2": { outcome: "done", value: { ci: "new" } } },
    { "gate-2": { outcome: "done", value: { ci: "check", fix: "tidy" } } },
  ]) assert.match(await reply(results), /CI limit reached/);
  assert.match(await reply({ "gate-2": { outcome: "failed", reason: "invalid gate" } }), /invalid gate/);
  for (const step of ["ci-1", "ready-1", "confirm-2", "ready-2"])
    assert.match(await reply({ [step]: { ...green, branch: "other" } }), /Expected main.*other/);
  const revised = await reply({ "confirm-2": moved, "ci-2": { ...green, ...moved }, "ready-2": moved, "tree-2": moved, "end-tree": moved }, 2);
  assert.deepEqual([revised.head, revised.ciCycles], [moved.head, 2]);
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "ci-2", "reviewer-2", "summary"]);
  records.delete("epic/art/board");

  // Opening a round cannot acknowledge an answer. An invalid handoff and an owner stop leave it due.
  const request = { to: "palette", id: "mix", need: "colours", why: "preview" };
  await declare("art", "paint", [request], [], []).run();
  await declare("art", "palette", [], [{ from: "paint", id: "mix", status: "done", note: "use blue" }], await rows("art").run()).run();
  const invalid = { ...blocked, question: " ", requests: [request] };
  owner = [{ value: { choice: "stop" } }];
  assert.match(await run({ "coder-1": invalid }, {}, { epic }), /owner ended the run/);
  assert.equal(unseen(await rows("art").run(), "paint").length, 1);

  // CI feedback records the answer the coder saw. A clean confirmation can use that same CI cycle.
  const confirmed = await run({
    "coder-1": { ...feedback, requests: [request] },
    "coder-2": { ...done, requests: [request] },
    "reviewer-2": pass,
  }, {}, { epic, ciCycles: 1, reviews: 1 });
  assert.match(briefs["coder-1"], /use blue/);
  assert.deepEqual([confirmed.ciCycles, confirmed.reviews, confirmed.head], [1, 1, clean.head]);
  assert.equal(unseen(await rows("art").run(), "paint").length, 0);

  // A continuation starts with the history of the stopped run but its own CI and review limits.
  const inherited = { task: "paint it", ended: "stopped", round: 7, ...setup, feedback: "", gaps: [], answers: [], evidence: [], history: ["### Round 7, review: 8/10\nfix x"] };
  const continued = await run({ "coder-8": done, "reviewer-8": pass }, { inherit: { outcome: "done", value: inherited } },
    { continue: "earlier", task: "add green", ciCycles: 1, reviews: 1 });
  assert.match(briefs["coder-8"], /paint it.*fix x.*The owner's follow-up.*add green/s);
  assert.match(continued.outcome, /passed.*1\/1.*1\/1.*9\/10/);

  // A long log yields first. Only move rules if the rendered prompt still exceeds the limit.
  const task = "Keep the palette accessible.".padEnd(18_912, "a");
  const rules = "Apply the design policy.".padEnd(73_688, "r");
  const longCI = { ...red, excerpt: "trace".repeat(2400) + "bad brush" };
  const handoff = { ...feedback, requests: [], report: "brush".repeat(600) };
  const ready = { ...done, requests: [] };
  await run({ "coder-1": handoff, "coder-2": ready, "reviewer-2": pass },
    { "ci-1": longCI }, { task, epic: { ...epic, rules } });
  assert.ok(briefs["coder-2"].includes(rules));
  assert.ok(!briefs["coder-2"].includes(longCI.excerpt));
  assert.match(briefs["coder-2"], /at h,.*ci.log.*bad brush/s);

  const largeRules = rules.repeat(2);
  const frozen = (brief) => /wave in full at `([^`]+)`/.exec(brief)[1];
  owner = [{ value: { choice: "answer", reason: "Use teal" } }];
  await run({ "coder-1": { ...blocked, requests: [] }, "coder-2": ready, "reviewer-2": bug,
    "coder-3": ready, "reviewer-3": pass }, {}, { task, epic: { ...epic, rules: largeRules } });
  const path = frozen(briefs["coder-1"]);
  assert.equal(readFileSync(path, "utf8"), largeRules);
  for (const name of ["coder-3", "reviewer-3"]) {
    assert.equal(frozen(briefs[name]), path);
    assert.ok(briefs[name].includes(task));
    assert.match(briefs[name], /wrong colour/);
    assert.match(briefs[name], /Use teal/);
  }

  // Even a task too long to fit by itself reaches the agent in full, including the last criterion.
  const huge = task.repeat(7) + "Final criterion";
  await run({ "coder-1": done, "reviewer-1": pass }, {}, { task: huge });
  for (const prompt of Object.values(briefs)) {
    const file = /evidence in `([^`]+)`/.exec(prompt)[1];
    assert.ok(readFileSync(file, "utf8").includes(huge));
  }

  // The owner's choice cannot establish that a failed interrupt stopped the writer.
  const thread = { threadId: "painting", status: "running", activeRunId: "brush", pendingBackgroundTasks: [] };
  const status = childProcess.execFile;
  mock.method(childProcess, "execFile", (file, args, opts, done) => {
    if (file === "git" || args[2] !== thread.threadId) return status(file, args, opts, done);
    assert.equal(file, "t3");
    assert.deepEqual(args.slice(0, 3), ["thread", "show", thread.threadId]);
    done(null, JSON.stringify({ thread }), "");
  });
  syncBuiltinESMExports();
  const failed = { outcome: "failed", reason: "the agent's turn was cut short: its turn could not be stopped", thread };
  for (const choice of ["stop", null, "again"]) {
    owner = [choice && { value: { choice } }];
    await assert.rejects(run({ "coder-1": failed }), /Agent stop unconfirmed.*painting/);
    assert.deepEqual(owner, []);
    assert.deepEqual(calls, ["coder-1"]);
  }
  await assert.rejects(run({ "coder-1": done, "reviewer-1": pass, summary: failed }), /Agent stop unconfirmed/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1", "summary"]);
  Object.assign(thread, { status: "interrupted", activeRunId: null });
  owner = [{ value: { choice: "stop" } }];
  assert.match(await run({ "coder-1": failed }), /owner ended the run/);
  assert.deepEqual(calls, ["coder-1", "summary"]);
  // A valid submission must not admit CI while a background writer is still running.
  Object.assign(thread, { threadId: "coder-1", status: "completed", pendingBackgroundTasks: [{ kind: "subagent", taskId: "writer" }] });
  await assert.rejects(run({ "coder-1": done }), /Agent stop unconfirmed.*coder-1/);
  assert.deepEqual(calls, ["coder-1"]);
  owner = [{ value: { choice: "again" } }];
  const malformed = { ...failed, reason: "the agent's result did not fit: wrong fields" };
  await assert.rejects(run({ "coder-1": malformed }), /Agent stop unconfirmed.*coder-1/);
  assert.deepEqual(calls, ["coder-1"]);
  // The reviewer can leave a subagent behind even when T3 has exhausted corrections.
  thread.threadId = "reviewer-1";
  await assert.rejects(checked(malformed), /Agent stop unconfirmed.*reviewer-1/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1"]);
  thread.pendingBackgroundTasks = [];
  assert.match(await checked(malformed), /no valid result/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1", "summary"]);
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  if (tmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = tmp;
  rmSync(root, { recursive: true, force: true });
}
