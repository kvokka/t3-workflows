// Exercise the whole loop with scripted agents, CI, worktree snapshots and owner answers.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertReviewBrief, fakeStep, records } from "./test-runtime.mjs";

const root = mkdtempSync(join(tmpdir(), "loop-"));
const project = join(root, "o", "paint");
mkdirSync(project, { recursive: true });
const writeGate = (command) => writeFileSync(join(project, "t3.json"), JSON.stringify({ scripts: [{ name: "ci", command }] }));
const blocked = { status: "blocked", question: "Which colour?", report: "", observations: [] };
const done = { status: "done", report: "ready", observations: [] };
const feedback = { ...done, status: "ci", report: "check the palette" };
const pass = { score: 9, findings: [], review: "", observations: [] };
const low = { ...pass, score: 8 };
const bug = { ...pass, findings: [{ weight: "blocking", text: "wrong colour" }] };
const clean = { head: "h", dirty: 0 };
const green = { ...clean, stable: true, code: 0, timedOut: false, seconds: 1, log: "ci.log", excerpt: "", previous: [] };
const red = { ...green, code: 1, excerpt: "bad brush" };
const { step } = T3;
T3.ask = () => Effect.sync(() => owner.shift());
T3.stop = (reason) => Effect.succeed(reason);

let owner, briefs, sessions, steps, calls, corrections;
T3.step = fakeStep((name, options, body) => {
  if (/^(ci|checks)-\d+$/.test(name)) calls.push(name);
  if (name.includes("/diagnosis-")) return Effect.succeed({ dead: false, details: "invalid output" });
  if (name in steps) return Effect.succeed(steps[name]);
  if (/^(ready|confirm|tree)-/.test(name)) return Effect.succeed(clean);
  if (/^ci-\d+$/.test(name)) return Effect.succeed(green);
  if (name.startsWith("hints-")) return Effect.succeed({ outcome: "done", value: { hints: [] } });
  return step(name, options, body);
});
T3.agent = { try: (name, { brief, model, thread, returns }) => Effect.sync(() => {
  calls.push(name);
  if (name === "summary") return sessions.summary ?? { outcome: "done", value: "the summary" };
  if (thread) {
    assert.equal(thread.threadId, name.split("-again")[0]);
    assert.equal(model, undefined);
    assert.doesNotMatch(brief, /paint it/);
  } else assert.deepEqual(model, name.startsWith("coder-")
    ? { instanceId: "codex-coder", model: "gpt-6.3-astra", options: [{ id: "reasoningEffort", value: "high" }] }
    : { instanceId: "claude-coder", model: "claude-fable-5-2", options: [{ id: "effort", value: "high" }] });
  if (!thread && name.startsWith("reviewer-")) assertReviewBrief(brief);
  assert.equal("checks" in returns.fields, name.startsWith("coder-"));
  assert.ok(name in sessions, `unexpected session ${name}`);
  briefs[name] = brief;
  const session = sessions[name];
  if (session?.outcome === "failed") return session;
  if (typeof session === "function") return { outcome: "done", value: session() };
  if (!session) return { outcome: "failed", reason: "the agent did not return a result: its turn ended with none accepted" };
  // T3 accepts corrections on this same call. Only the final failure reaches agent.try's caller.
  for (const value of Array.isArray(session) ? session : [session]) {
    const problem = returns.validate(value);
    if (problem === true) return { outcome: "done", value };
    corrections.push(problem);
  }
  return { outcome: "failed", thread: { threadId: name }, reason: `the agent's result did not fit: ${corrections.at(-1)}` };
}) };
const loop = (await import("../review-loop.mjs")).default;
const run = (agents, results = {}, input = {}) => {
  writeGate("check");
  briefs = {};
  calls = [];
  corrections = [];
  sessions = agents;
  steps = {
    setup: { outcome: "done", value: { base: "b", branch: "main", worktree: project } },
    budgets: { outcome: "done", value: { ci: 900, test: 20 } },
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
  const result = await run(confirm, { "ci-1": { ...green, seconds: 23 } }, { ciCycles: 1 });
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "reviewer-2", "summary"]);
  assert.match(briefs["coder-2"], /targeted tests only.*check the palette.*23 seconds/s);
  assert.equal(result.ciCycles, 1);
  assert.equal(result.reviews, 1);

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
  const incoming = { ...bug, checks: [requestCheck] };
  await run({
    "coder-1": { ...done, checks: [requestCheck] }, "reviewer-1": incoming, "coder-2": done, "reviewer-2": pass,
  }, { "checks-1": [checkedMix], "ci-1": { ...green, log: "first.log" } });
  assert.deepEqual(calls, ["coder-1", "ci-1", "checks-1", "reviewer-1", "coder-2", "ci-2", "reviewer-2", "summary"]);
  assert.match(briefs["reviewer-2"], /Earlier cycles.*first\.log.*mix\.log/s);
  assert.doesNotMatch(briefs["reviewer-2"], /palette trace/);
  const kept = records.get("review-loop/runs/loop-test");
  await run({ "coder-3": done, "reviewer-3": pass },
    { inherit: { outcome: "done", value: { ...kept, ended: "passed" } } }, { continue: "previous" });
  assert.match(briefs["reviewer-3"], /Earlier cycles.*first\.log.*mix\.log/s);
  assert.doesNotMatch(briefs["reviewer-3"], /palette trace/);

  const long = { command: "mix".repeat(3000), why: "blend".repeat(3000) };
  const stale = "obsolete".repeat(990);
  await run({ "coder-3": { ...done, checks: [long] }, "reviewer-3": pass }, {
    inherit: { outcome: "done", value: { ...kept, ended: "passed", evidence: [stale, "latest.log"] } },
    "checks-3": [{ ...checkedMix, ...long, stable: false, unreadable: true, excerpt: "no such file" }],
  }, { continue: "previous" });
  assert.match(briefs["reviewer-3"], /At h \(tree dirty or changed\).*mix\.log.*no such file.*latest\.log/s);
  assert.doesNotMatch(briefs["reviewer-3"], /obsolete|(?:mix|blend){100}/);
  assert.ok(records.get("review-loop/runs/loop-test").evidence.join("\n\n").length <= 8000);

  const moved = { head: "new", dirty: 0 };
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
  const reds = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`ci-${i + 1}`, red]));
  assert.match(await run(coders, reds), /CI limit reached.*15\/15.*0\/3/);
  assert.match(briefs["coder-2"], /targeted tests only.*bad brush/s);
  assert.match(await run({ "coder-1": done, "reviewer-1": bug, "coder-2": done }, { "ci-2": red }, { ciCycles: 2 }),
    /CI limit reached.*1\/3/);
  assert.match(briefs["coder-2"], /wrong colour/);

  const suggestion = { ...low, findings: [{ weight: "desirable", text: "name the palette" }] };
  const one = { ciCycles: 1, reviews: 1 };
  const checked = (review, input = {}) => run({ "coder-1": done, "reviewer-1": review }, {}, { ...one, ...input });
  const corrected = await checked([low, suggestion, pass]);
  assert.deepEqual([corrected.ciCycles, corrected.reviews, corrected.score], [1, 1, 9]);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1", "summary"]);
  assert.equal(corrections.length, 2);
  for (const reason of corrections) assert.match(reason, /blocking.*9/);
  assert.match(briefs["reviewer-1"], /0–3.*4–6.*7–8.*9.*10/s);

  assert.match(await checked([low, suggestion, low]), /not passed: review 1.*no valid result/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1", "summary"]);
  assert.equal(records.get("run-results/loop-test").disposition, "stopped");
  assert.equal(records.get("run-results/loop-test").score, null);
  assert.match(await checked(null), /no valid result.*reviewer-1/);
  assert.match((await checked(suggestion, { passScore: 8 })).outcome, /^passed/);
  assert.match((await checked([pass, { ...pass, score: 9.5 }], { passScore: 9.5 })).outcome, /^passed/);
  assert.match(corrections[0], /9\.5/);
  const perfect = await checked([suggestion, { ...suggestion, score: 10 }], { passScore: 10 });
  assert.equal(perfect.score, 10);
  assert.match(await checked({ ...bug, score: 10 }, { passScore: 0 }), /blocking findings/);
  assert.match(await checked([low, { ...bug, score: 6 }]), /score 6.*under 9.*blocking findings/);
  assert.equal(records.get("run-results/loop-test").score, 6);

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
  for (const at of [moved, { ...clean, dirty: 1 }]) {
    const changed = await run({ "coder-1": done, "reviewer-1": pass }, { "end-tree": at });
    assert.match(changed.outcome, /^not passed: the tree changed/);
    assert.equal(changed.head, clean.head);
    const stored = records.get("run-results/loop-test");
    assert.equal(stored.disposition, "stopped");
    assert.equal(stored.head, changed.head);
    assert.equal(stored.outcome, changed.outcome);
  }
  assert.match(await run({}, {}, { passScore: 11 }), /passScore/);

  const pending = { from: "client", to: "paint", id: "swatches", need: "list", why: "selector", answer: null };
  const board = { "board-1": { rows: [] }, "board-save-1": "", "board-gate-1": { rows: [pending] } };
  assert.match(await run({ "coder-1": { ...done, requests: [] } }, board, { ciCycles: 1, epic: { id: "art", repo: "paint", rules: "" } }),
    /CI limit reached.*swatches/);

  // Opening a round cannot acknowledge an answer. An invalid handoff and an owner stop leave it due.
  const { board: rows, declare, unseen } = await import("./requests.mjs");
  const request = { to: "palette", id: "mix", need: "colours", why: "preview" };
  const epic = { id: "art", repo: "paint", rules: "" };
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
  const inherited = { task: "paint it", ended: "stopped", round: 7, base: "b", answers: [], evidence: [], history: ["### Round 7, review: 8/10\nfix x"] };
  const continued = await run({ "coder-8": done, "reviewer-8": pass }, { inherit: { outcome: "done", value: inherited } },
    { continue: "earlier", task: "add green", ciCycles: 1, reviews: 1 });
  assert.match(briefs["coder-8"], /paint it.*add green.*fix x/s);
  assert.match(continued.outcome, /passed.*1\/1.*1\/1.*9\/10/);

  // The owner's choice cannot establish that a failed interrupt stopped the writer.
  const thread = { threadId: "painting", status: "running", activeRunId: "brush" };
  mock.method(childProcess, "execFile", (file, args, _opts, done) => {
    assert.equal(file, "t3");
    assert.deepEqual(args.slice(0, 3), ["thread", "show", "painting"]);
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
  thread.status = "interrupted";
  thread.activeRunId = null;
  owner = [{ value: { choice: "stop" } }];
  assert.match(await run({ "coder-1": failed }), /owner ended the run/);
  assert.deepEqual(calls, ["coder-1", "summary"]);
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
}

const { sinceReview } = await import("./review-loop-history.mjs");
const { tooLarge } = await import("./persist.mjs");

const history = [
  "### Round 1, coder: done\nr1",
  "### Round 1, review: 8/10, continue\nfix x",
  "### Round 2, coder: ci\nr2",
  "### Round 3, coder: done\nr3",
];
assert.equal(sinceReview(history), history.slice(1).join("\n\n"));
assert.equal(sinceReview(history.slice(0, 2)), history[1]);
assert.equal(sinceReview(history.slice(0, 1)), history[0]);
assert.equal(sinceReview([]), "(none yet)");

assert.ok(tooLarge("the agent could not be started: Could not start the thread: Message exceeds 120,000 characters after expanding quotes (it has 120,446). Shorten it and try again."));
assert.ok(!tooLarge("the agent timed out"));
assert.ok(!tooLarge(undefined));
