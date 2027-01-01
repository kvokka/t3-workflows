// The rounds of a loop: which sessions, CI runs and checks follow each other, what each is told, and what ends the run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  blocked, briefs, bug, calls, clean, corrections, done, feedback, goOn, green, moved, owner, pass, project, red, run,
  saved, setup, steps, suggestion, writeGate,
} from "../support/review-loop.mjs";
import { commands, records } from "../support/runtime.mjs";

const verdict = () => records.get("run-results/loop-test");
// The coder edits the candidate after setup. Let the loop read the resulting project file.
const changeGate = (command) => () => {
  writeGate(command);
  return done;
};

test("the loop reads the gate its coder committed, unless the input gives the command, and a gate without a command ends it", async () => {
  assert.match((await run({ "coder-1": changeGate("echo passed"), "reviewer-1": pass })).outcome, /^passed/);
  assert.match(briefs["coder-1"], /mise run --continue-on-error check`/);
  assert.match((await run({ "coder-1": changeGate(""), "reviewer-1": pass }, {}, { ci: "one-off" })).outcome, /^passed/);
  assert.match(await run({ "coder-1": changeGate("") }, {}, { ciCycles: 1 }), /tasks\.toml:.*check needs a command/);
  assert.deepEqual(calls, ["coder-1", "summary"]);
});

test("the owner's answer and a question left unanswered reach the next coder, and the review limit ends the run with its blocking findings", async () => {
  owner.answers = [{ value: { choice: "answer", reason: "paint it blue" } }, null];
  const ended = await run({ "coder-1": blocked, "coder-2": blocked, "coder-3": done, "reviewer-3": bug }, {}, { reviews: 1 });
  assert.deepEqual(calls, ["coder-1", "coder-2", "coder-3", "ci-3", "reviewer-3", "summary"]);
  assert.match(briefs["coder-1"], /create_goal.*Run targeted tests with a filter/s);
  assert.doesNotMatch(briefs["coder-1"], /Never run tests/);
  assert.match(briefs["coder-1"], /file-level documentation check, limit it to changed pages.*before you capture/s);
  assert.match(briefs["coder-3"], /final commit.*after submission.*next round/s);
  assert.match(briefs["coder-3"], /paint it blue.*the owner left it unanswered: decide it yourself/s);
  assert.match(ended, /review limit reached.*blocking findings/);
});

const confirm = { "coder-1": feedback, "coder-2": done, "reviewer-2": pass };
test("green feedback on the last allowed CI cycle still permits confirmation and review", async () => {
  const result = await run(confirm, { "ci-1": { ...green, seconds: 1200 } }, { ciCycles: 1 });
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "reviewer-2", "summary"]);
  assert.match(briefs["coder-2"], /Run targeted tests with a filter.*check the palette.*20 minutes total including lock waits \(command limit 15 minutes\)/s);
  assert.doesNotMatch(briefs["coder-2"], /stopped it at its budget/);
  assert.equal(result.ciCycles, 1);
  assert.equal(result.reviews, 1);
});

test("an invalid check prevents confirmation of green feedback unless the input supplies the command", async () => {
  const replaced = { ...confirm, "coder-2": changeGate("") };
  assert.match(await run(replaced, {}, { ciCycles: 2 }), /check needs a command/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "summary"]);
  assert.equal((await run(replaced, {}, { ci: "one-off" })).ciCycles, 1);
});

const requestCheck = { command: "mix", why: "blend" };
const checkedMix = { ...requestCheck, ...clean, left: clean, code: 0, stable: true, timedOut: false, seconds: 2, log: "mix.log", excerpt: "palette trace" };
test("a check the coder asks for runs on the checkpoint, and the confirmation names each log once", async () => {
  await run({ ...confirm, "coder-1": { ...feedback, checks: [requestCheck] } }, { "check-1-1": checkedMix });
  assert.deepEqual(calls, ["coder-1", "ci-1", "check-1-1", "coder-2", "reviewer-2", "summary"]);
  const brief = briefs["reviewer-2"];
  assert.match(brief, /check the palette.*ready/s);
  assert.match(brief, /Round 1.*confirmed in round 2/s);
  for (const log of ["ci.log", "mix.log"]) assert.equal(brief.split(log).length, 2);
  assert.match(brief, /blend.*At h, exit 0.*mix\.log/s);
  assert.doesNotMatch(brief, /palette trace/);
  assert.match(briefs["coder-2"], /palette trace/);
});

test("only a coder's request starts checks, and older results keep their revision and path without their excerpts, also in a continuation", async () => {
  const incoming = [{ ...bug, checks: [requestCheck] }, bug];
  await run({
    "coder-1": { ...done, checks: [requestCheck] }, "reviewer-1": incoming, "coder-2": done, "reviewer-2": pass,
  }, { "check-1-1": checkedMix, "ci-1": { ...green, log: "first.log" } });
  assert.match(corrections[0], /excess property.*"checks"/s);
  assert.deepEqual(calls, ["coder-1", "ci-1", "check-1-1", "reviewer-1", "coder-2", "ci-2", "reviewer-2", "summary"]);
  assert.match(briefs["reviewer-2"], /Earlier cycles.*first\.log.*mix\.log/s);
  assert.doesNotMatch(briefs["reviewer-2"], /palette trace/);
  await goOn({ "coder-3": done, "reviewer-3": pass }, (await saved.get.run()).value);
  assert.match(briefs["reviewer-3"], /Earlier cycles.*first\.log.*mix\.log/s);
  assert.doesNotMatch(briefs["reviewer-3"], /palette trace/);
});

test("a first CI that is cancelled, or a question, leaves the report just finished in the store", async () => {
  for (const waiting of [false, true]) {
    const original = T3.ask;
    if (waiting) T3.ask = () => Effect.fail(new Error("cancelled at question"));
    try {
      await assert.rejects(run({ "coder-1": waiting ? { ...blocked, report: "progress" } : feedback },
        { "ci-1": new Error("cancelled during CI") }), /cancelled/);
    } finally {
      T3.ask = original;
    }
    const checkpoint = (await saved.get.run()).value;
    assert.equal(checkpoint.round, 1);
    assert.match(checkpoint.history[0], waiting ? /progress.*Which colour/s : /check the palette/);
    await goOn({ "coder-2": done, "reviewer-2": pass }, checkpoint);
    assert.ok(calls.includes("ci-2"));
    assert.ok(briefs["coder-2"].includes(checkpoint.history[0]));
  }
});

test("a new run never takes credit for a previous attempt, even if the SHA is unchanged", async () => {
  const resume = async () => {
    await goOn({ "coder-2": done, "reviewer-2": pass }, (await saved.get.run()).value, {}, { task: "try another brush" });
    assert.deepEqual(calls, ["coder-2", "ci-2", "reviewer-2", "summary"]);
    assert.match(briefs["coder-2"], /Previous attempt only/);
    return briefs["coder-2"];
  };
  const failed = { ...red, stable: false, dirty: 2, log: "failed.log", excerpt: "long".repeat(4000) + "bad brush" };
  await run({ "coder-1": feedback }, { "ci-1": failed }, { ciCycles: 1 });
  const brief = await resume();
  assert.match(brief, /CI `[^`]*mise run --continue-on-error check` exited 1.*at h, with 2 uncommitted paths.*failed.log.*bad brush/s);
  assert.doesNotMatch(brief, /(?:long){1000}/);
  await assert.rejects(run({ "coder-1": { ...feedback, checks: [requestCheck] } },
    { "ci-1": red, "check-1-1": new Error("cancelled during checks") }), /cancelled during checks/);
  assert.match(await resume(), /exited 1.*ci.log.*bad brush/s);
  await assert.rejects(run({
    "coder-1": { ...done, report: "changed paint" },
    "reviewer-1": () => { throw new Error("cancelled during review"); },
  }), /cancelled during review/);
  const resumed = await resume();
  assert.match(resumed, /changed paint/);
  assert.match(resumed, /exited 0.*at h,.*ci.log/s);
});

test("a tree that CI left dirty and a head that moved after the checks are told to the next coder, and CI runs again", async () => {
  await run(confirm, { "ci-1": { ...green, dirty: 1, stable: false }, "ready-1": { ...clean, head: "moved", dirty: 2 }, "base-1": null });
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "ci-2", "reviewer-2", "summary"]);
  assert.match(briefs["coder-2"], /1 uncommitted paths.*After checks: moved, 2 uncommitted paths/s);
});

const inherited = { task: "paint it", round: 7, ...setup, feedback: "", gaps: [], answers: [], evidence: [], history: ["### Round 7, review: 8/10\nfix x"] };
test("a continuation holds its evidence to a size: the newest, without the stale and the long", async () => {
  const long = { command: "mix".repeat(3000), why: "blend".repeat(3000) };
  await goOn({ "coder-8": { ...done, checks: [long] }, "reviewer-8": pass }, { ...inherited, evidence: ["obsolete".repeat(990), "latest.log"] },
    { "check-8-1": { ...checkedMix, ...long, stable: false, unreadable: true, excerpt: "no such file" } });
  assert.match(briefs["reviewer-8"], /At h \(tree dirty or changed\).*mix\.log.*no such file.*latest\.log/s);
  assert.doesNotMatch(briefs["reviewer-8"], /obsolete|(?:mix|blend){100}/);
  assert.ok((await saved.get.run()).value.evidence.join("\n\n").length <= 8000);
});

test("a confirmation at a new head runs CI again, and the reviewer sees the earlier cycle at its own head", async () => {
  await run(confirm, { "ci-1": { ...green, seconds: 600 }, "candidate-2": moved, "ci-2": { ...green, ...moved },
    "ready-2": moved, "tree-2": moved, "end-tree": moved });
  assert.match(briefs["coder-1"], /Run targeted tests with a filter/);
  assert.match(briefs["coder-2"], /Run targeted tests with a filter.*10 minutes/s);
  assert.ok(calls.includes("ci-2"));
  assert.match(briefs["reviewer-2"], /at new.*Earlier cycles.*at h,/s);
});

test("an earlier red cycle reaches the reviewer by its log, without the excerpt", async () => {
  await run(confirm, { "ci-1": { ...red, log: "failed.log" } });
  assert.match(briefs["reviewer-2"], /Earlier cycles.*exited 1.*failed\.log/s);
  assert.doesNotMatch(briefs["reviewer-2"], /bad brush/);
});

test("red cycles never buy a review: they spend the same budget before and after one", async () => {
  const coders = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`coder-${i + 1}`, done]));
  const reds = {};
  for (let i = 1; i <= 15; i++) {
    reds[`ci-${i}`] = { ...red, head: `attempt-${i}` };
    reds[`ready-${i}`] = { ...clean, head: `attempt-${i}` };
  }
  assert.match(await run(coders, reds), /CI limit reached.*15\/15.*0\/3/);
  assert.match(briefs["coder-2"], /Run targeted tests with a filter.*bad brush/s);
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
});

test("CI retries leave the open review items and the owner's instructions in every handoff", async () => {
  owner.answers = [{ value: { choice: "answer", reason: "avoid cyan" } }];
  await run({
    "coder-1": blocked, "coder-2": done,
    "reviewer-2": { ...bug, findings: [...bug.findings, { weight: "blocking", text: "missing label" }] },
    "coder-3": { ...done, report: "older patch" }, "coder-4": feedback, "coder-5": done, "reviewer-5": pass,
  }, { "ci-3": { ...red, excerpt: "bad colour" }, "ci-4": red });
  assert.match(briefs["coder-5"], /wrong colour.*missing label.*check the palette.*avoid cyan.*bad brush/s);
  assert.doesNotMatch(briefs["coder-5"], /older patch/);
  assert.match(briefs["reviewer-5"], /wrong colour.*missing label.*older patch.*check the palette.*avoid cyan/s);
});

const one = { ciCycles: 1, reviews: 1 };
const checked = (review, fresh = review) => run({ "coder-1": done, "reviewer-1": review, "reviewer-1-fresh": fresh }, {}, one);
test("a desirable finding passes with its score, which the reviewer's brief explains", async () => {
  const suggested = await run({ "coder-1": done, "reviewer-1": suggestion });
  assert.deepEqual([suggested.ciCycles, suggested.reviews, suggested.score], [1, 1, 8]);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1", "summary"]);
  assert.deepEqual(corrections, []);
  assert.match(suggested.outcome, /^passed/);
  assert.match(briefs["reviewer-1"], /0 to 3.*4 to 6.*7 to 8.*9.*10/s);
});

test("an invalid review gets one new session with the same brief on the same commit, and a score is kept even with blocking findings", async () => {
  assert.deepEqual([(await checked(null, pass)).ciCycles, verdict().score], [1, 9]);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1", "reviewer-1-fresh", "summary"]);
  assert.equal(briefs["reviewer-1-fresh"].replaceAll("/reviewer-1-fresh", "/reviewer-1"), briefs["reviewer-1"]); // each in a copy of its own
  assert.match(await checked(null), /review 1 gave no valid result.*reviewer-1-fresh/);
  assert.equal(verdict().disposition, "stopped");
  assert.equal(verdict().score, null);
  assert.match(await checked({ ...bug, score: 10 }), /blocking findings/);
  assert.equal(verdict().score, 10);
});

test("a tree that CI moved, dirtied, left unstable or timed out on spends the cycle", async () => {
  for (const state of [
    { "ready-1": moved, "base-1": null }, { "ready-1": { ...clean, dirty: 1 } },
    { "ci-1": { ...green, stable: false } }, { "ci-1": { ...green, timedOut: true } },
  ]) assert.match(await run({ "coder-1": done }, state, { ciCycles: 1 }), /CI limit reached/);
  assert.match(await run({}, {}, { reviews: 0 }), /positive integers/);
});

test("a submission that does not fit is corrected in its turn, and a coder blocked without a question is asked again in its thread", async () => {
  await checked([{ ...pass, score: 11 }, { ...bug, findings: [{ weight: "blocking", text: " " }] }, pass]);
  assert.match(corrections[0], /score must be a number/);
  assert.match(corrections[1], /findings must have text/);
  await run({ "coder-1": [{ ...blocked, question: " " }, done], "reviewer-1": pass }, {}, one);
  assert.match(corrections[0], /blocked requires a meaningful question/);
  await run({ "coder-1": [{ ...blocked, checks: [{ command: "true", why: "It decides" }] }, done], "reviewer-1": pass }, {}, one);
  assert.match(corrections[0], /blocked waits for the owner and runs no checks/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1", "summary"]);
  owner.answers = [{ value: { choice: "again" } }];
  await run({ "coder-1": { ...blocked, question: " " }, "coder-1-again": done, "reviewer-1": pass }, {}, one);
  assert.match(briefs["coder-1-again"], /blocked requires a meaningful question/);
  assert.deepEqual(owner.answers, []);
});

test("a tree that changes under the summary ends the run as not passed, at the tree it has", async () => {
  for (const at of [moved, { ...clean, dirty: 1 }, { ...clean, branch: "different" }]) {
    const changed = await run({ "coder-1": done, "reviewer-1": pass, summary: () => {
      steps["end-tree"] = at;
      return { outcome: "done", value: { summary: "summary changed the tree" } };
    } });
    assert.match(changed, /^not passed: the tree changed/);
    assert.doesNotMatch(briefs.summary, /ended: passed/);
    const stored = verdict();
    assert.equal(stored.disposition, "stopped");
    assert.equal(stored.head, at.head);
    assert.equal(stored.branch, at.branch);
    assert.equal(changed, `${stored.outcome}. The work is in ${project}, on ${at.branch}, at ${at.head}.`);
  }
});

test("a continuation starts with the history of the stopped run but its own CI and review limits", async () => {
  const continued = await goOn({ "coder-8": done, "reviewer-8": pass }, inherited, {}, { task: "add green", ciCycles: 1, reviews: 1 });
  assert.match(briefs["coder-8"], /paint it.*fix x.*The owner's follow-up.*add green/s);
  assert.match(continued.outcome, /passed.*1\/1.*1\/1.*9\/10/);
});

test("a continuation that adds no report keeps the summary it inherited and starts no summarizer", async () => {
  owner.answers = [{ value: { choice: "stop" } }];
  await goOn({ "coder-8": null }, { ...inherited, summarized: { through: 1, text: "old summary", run: "earlier" } });
  assert.deepEqual([calls, verdict().summary], [["coder-8"], "old summary"]);
});

const task = "Keep the palette accessible.".padEnd(100_000, "a");
test("a brief too long for T3 gives up the log first and keeps its task in the message", async () => {
  const longCI = { ...red, excerpt: "trace".repeat(2400) + "bad brush" };
  await run({ "coder-1": feedback, "coder-2": done, "reviewer-2": pass }, { "ci-1": longCI }, { task });
  assert.ok(briefs["coder-2"].includes(task));
  assert.ok(!briefs["coder-2"].includes(longCI.excerpt));
  assert.match(briefs["coder-2"], /at h,.*ci.log.*bad brush/s);
});

test("a task too long to fit by itself reaches every session in a file, whole and with the findings and the answers", async () => {
  const huge = task.repeat(2) + "Final criterion";
  owner.answers = [{ value: { choice: "answer", reason: "Use teal" } }];
  await run({ "coder-1": blocked, "coder-2": done, "reviewer-2": bug, "coder-3": done, "reviewer-3": pass }, {}, { task: huge });
  const inFile = (name) => readFileSync(/evidence in `([^`]+)`/.exec(briefs[name])[1], "utf8");
  for (const name of Object.keys(briefs)) assert.ok(inFile(name).includes(huge), name);
  for (const name of ["coder-3", "reviewer-3", "summary"]) assert.match(inFile(name), /wrong colour.*Use teal|Use teal.*wrong colour/s);
});

const thread = { threadId: "painting", status: "running", activeRunId: "brush" };
const failed = { outcome: "failed", reason: "the agent's turn was cut short: its turn could not be stopped", thread };
test("the owner's choice cannot establish that a failed interrupt stopped the writer: only its thread does", async () => {
  commands.threads.painting = thread;
  for (const choice of ["stop", null, "again"]) {
    owner.answers = [choice && { value: { choice } }];
    await assert.rejects(run({ "coder-1": failed }), /Agent stop unconfirmed.*painting/);
    assert.deepEqual(owner.answers, []);
    assert.deepEqual(calls, ["coder-1"]);
  }
  await assert.rejects(run({ "coder-1": done, "reviewer-1": pass, summary: failed }), /Agent stop unconfirmed/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1", "summary"]);
  commands.threads.painting = { ...thread, status: "interrupted", activeRunId: null };
  owner.answers = [{ value: { choice: "stop" } }];
  assert.match(await run({ "coder-1": failed }), /owner ended the run/);
  assert.deepEqual([calls, verdict().summary], [["coder-1"], null]);
});

// A thread whose turn ended with a subagent still at work, and what the workflow gets when its result does not fit.
const leaving = (threadId) => ({ threadId, status: "completed", activeRunId: null, pendingBackgroundTasks: [{ kind: "subagent", taskId: "writer" }] });
const malformed = (threadId) => ({ outcome: "failed", reason: "the agent's result did not fit: wrong fields", thread: { threadId } });
test("a coder's submission, valid or not, admits no CI while its background writer still runs", async () => {
  commands.threads["coder-1"] = leaving("coder-1");
  await assert.rejects(run({ "coder-1": done }), /Agent stop unconfirmed.*coder-1/);
  assert.deepEqual(calls, ["coder-1"]);
  owner.answers = [{ value: { choice: "again" } }];
  await assert.rejects(run({ "coder-1": malformed("coder-1") }), /Agent stop unconfirmed.*coder-1/);
  assert.deepEqual(calls, ["coder-1"]);
});

test("a reviewer that leaves a subagent behind stops the run, and gets its new session once it is gone", async () => {
  const review = malformed("reviewer-1");
  commands.threads["reviewer-1"] = leaving("reviewer-1");
  await assert.rejects(checked(review), /Agent stop unconfirmed.*reviewer-1/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1"]);
  delete commands.threads["reviewer-1"];
  assert.match(await checked(review), /no valid result/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1", "reviewer-1-fresh", "summary"]);
});
