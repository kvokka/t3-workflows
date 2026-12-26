// How a review's findings weigh in planning: when a plan goes back to its architect, when the owner is asked about it and
// what its builders are left. The same for an epic and for a milestone that a review loop builds.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { provenTo, sandbox } from "../support/repos.mjs";
import { assertReviewBrief, fakeAgent, fakeStart, git, validate } from "../support/runtime.mjs";

const { endExecution } = await import("../../workflows/src/engine/executions.mjs");
const { planOf } = await import("../../workflows/src/epic/plan.mjs");
const { reviewEntry } = await import("../../workflows/src/loop/history.mjs");
const { architect } = await import("../../workflows/src/program/architect.mjs");
const { buildOf } = await import("../../workflows/src/program/build.mjs");
const { readPrompts } = await import("../../workflows/src/sessions/prompts.mjs");
const { settingsOf } = await import("../../workflows/src/settings/run.mjs");

const { repo, cleanup } = sandbox("findings");
after(cleanup);
const [platform, web] = ["platform", "web"].map((name) => repo(name));
const heads = Object.fromEntries(Object.entries({ platform, web }).map(([name, path]) => [name, git(path, "rev-parse", "HEAD")]));
provenTo(platform, "main");
fakeGitHub("https://github.com/o/platform"); // a question of the program's architect is also written on its issue
const epicPrompts = await readPrompts("epic", ["architect", "plan-review", "scout"], "French").run();
const programPrompts = await readPrompts("program", ["milestone", "by-loop", "plan-review", "stand"], "French").run();
const settings = await settingsOf({}, { id: "findings-test" }).run();

let sessions; // name of a session -> its result
let asked; // the questions the owner got
let calls; // name of a session -> what it was started with
let choice; // the owner's answer to a session that gave no result
beforeEach(() => { choice = "stop"; endExecution("findings-test"); }); // each test is a run of its own
T3.agent = fakeAgent((name, options) => {
  assert.ok(name in sessions, `no session ${name} was expected`);
  assert.ok(!(name in calls), `duplicate session ${name}`);
  calls[name] = options;
  return sessions[name];
});
T3.ask = (name, question) => {
  assert.equal(question.kind, "stuck");
  asked.push(`${name} ${question.data.body}`);
  return Effect.succeed(choice && { value: { choice } });
};

const done = (value) => ({ outcome: "done", value });
const dead = { outcome: "failed", reason: "the provider is down" };
const review = (...findings) => done({ findings: findings.map(([weight, text]) => ({ weight, text })) });
const task = { title: "T", criteria: ["works"], repos: [{ repo: "web", task: "build it", done: "it runs" }], seams: [], shared: "" };
const answer = { choice: "approve" };
const refused = (reason) => [{ dispute: "a check", risk: "it breaks", reason, cost: "a day" }];
const claude = (model, effort = "high") => ({ instanceId: "claudeAgent", model, options: [{ id: "effort", value: effort }] });
const custom = { model: "sonnet", effort: "low" };
const multiple = { planReviewers: [custom, {}] };
const accepted = (plan) => done({ ...plan, replies: [] });
const twice = { "plan-1": done(task), "plan-1-review-1": review(["blocking", "no seam"]), "plan-2": accepted(task) };
const currency = { choice: "answer", reason: "EUR" };
const clarify = { ...task, repos: [], question: "Which currency?" };
const first = { done: false, title: "M", task: "the task", note: "n" };
const block = review(["blocking", "cannot be built"]);
const respond = ({ facts, folded = {}, choices }, replies, details) => {
  assert.doesNotMatch(JSON.stringify([facts, folded, choices]), /Save CSV|Check export|autoMerge=/);
  asked.push([...facts, ...Object.values(folded), details].join("\n"));
  const { expected, ...value } = replies.shift() ?? answer;
  const offered = choices.map((c) => c.value);
  if (expected) assert.deepEqual(offered, expected);
  if (value.withdrawn) return Effect.succeed(null);
  assert.ok(offered.includes(value.choice));
  return Effect.succeed({ value });
};

// The plan of an epic by the results of its sessions: `{ plan, outline, questions }`.
const epic = async (results, input = {}, choices = []) => {
  sessions = { "scout-web": done({ involved: true, digest: "web" }), ...results };
  asked = [];
  calls = {};
  const owner = (question, details) => {
    if (question.kind === "question") {
      assert.match(question.facts[0], /Read the question and draft in T3/);
      assert.doesNotMatch(JSON.stringify(question), /Which currency\?/);
      assert.match(details, /Which currency\?/);
    }
    return respond(question, choices, details);
  };
  const ctx = {
    input: { project: platform, ...input }, run: { id: "r" }, settings, refs: {}, branch: "main", headline: "h", prompts: epicPrompts,
    places: { platform: { path: platform, base: heads.platform }, web: { path: web, base: heads.web } },
    repos: { platform: { path: platform, base: heads.platform }, web: { path: web, base: heads.web, repository: "o/web" } },
    names: ["web"], about: () => "", inRepo: () => ({}), worktrees: () => Effect.void, owner, log: [],
  };
  const result = await planOf(ctx).run();
  return { ...result, log: ctx.log };
};
// A milestone's task, built by a review loop, likewise.
const milestone = (results, input = {}, choices = []) => {
  sessions = results;
  asked = [];
  calls = {};
  const asking = (name, question, details) => respond(question, choices, details);
  return architect({
    input: { project: platform, goal: "g", autoMerge: false, ...input }, run: { id: "findings-test" }, settings, n: 1, headline: "h",
    branch: "main", issue: "https://github.com/o/platform/issues/1", prompts: programPrompts,
    setup: { loop: true, repos: {}, places: { platform }, planning: { platform: heads.platform }, bases: heads, worktree: platform },
    where: "w", publish: () => Effect.succeed("\n\nthe pull requests"), asking, end: (reason) => Effect.fail(new Error(reason)),
  }).run();
};

// What both architects and their reviewers are told. The architect writes to the owner in the owner's language.
const checkPlanningBriefs = (name) => {
  const { brief, returns } = calls[name];
  const { brief: review } = calls[`${name}-review-1`];
  assert.match(brief, /State the decision in one sentence.*recommend one.*link\s+the page that grants it and give the steps/s);
  assert.match(brief, /proposed new obligations.*spending with its cost.*in\s+`decisions`/s);
  assert.match(brief, /`decisions`, in French/);
  assert.doesNotMatch(brief, /`replies`/);
  assert.ok(!("replies" in returns.fields));
  assert.ok("replies" in calls[name.replace("-1", "-2")].returns.fields);
  for (const text of [brief, review]) {
    assert.match(text, /12,000 changed lines.*tests included.*generated files/s);
    assert.match(text, /background work.*10 minutes of silence/s);
  }
  assertReviewBrief(review);
  assert.match(review, /expense\s+that\s+nobody\s+asked\s+for/);
  assert.doesNotMatch(review, /spending with its cost|link\s+the page|French/);
};

test("the architect gets no other turn once somebody put another worktree at the place of the program's", async () => {
  const results = {
    "milestone-1": done(first),
    get "milestone-1-review-1"() { provenTo(platform, "somebody"); return block; },
    "milestone-2": accepted(first),
  };
  try {
    await assert.rejects(milestone(results), /platform was not created by main, so nothing in it changes/);
  } finally {
    provenTo(platform, "main");
  }
  assert.deepEqual(Object.keys(calls), ["milestone-1", "milestone-1-review-1"]);
});

test("the architect of a program gets no other turn while somebody else's work lies in its worktree, committed or not", async () => {
  const file = join(platform, "personal");
  for (const [leave, found] of [
    [() => writeFileSync(file, "notes"), /found main at \S+ with 1 uncommitted paths/],
    [() => git(platform, "commit", "--allow-empty", "-qm", "docs: mine"), /found main at \S+ with 0 uncommitted paths/],
  ]) {
    const results = {
      "milestone-1": done(first),
      get "milestone-1-review-1"() { leave(); return block; },
      "milestone-2": accepted(first),
    };
    try {
      await assert.rejects(milestone(results), found);
    } finally {
      rmSync(file, { force: true });
      git(platform, "reset", "-q", "--hard", heads.platform);
    }
    assert.deepEqual(Object.keys(calls), ["milestone-1", "milestone-1-review-1"]);
  }
});

test("an ambiguous plan goes back to the same architect before review or any work starts", async () => {
  await epic({ "plan-1": done({ ...task, repos: [task.repos[0], task.repos[0]] }), "plan-2": done(task), "plan-2-review-1": review() });
  assert.match(calls["plan-1"].brief, /web/);
  assert.match(calls["plan-2"].brief, /more than one task for web/);
  assert.equal(calls["plan-1-review-1"], undefined);
});

test("a plan goes to the reviewer of the settings, and the input names other reviewers or none", async () => {
  await epic({ "plan-1": done(task), "plan-1-review-1": review() });
  assert.deepEqual(calls["plan-1-review-1"].model, claude("opus"));
  assert.deepEqual((await epic({ "plan-1": done(task) }, { planReviewers: [] })).plan, task);
  await epic({ "plan-1": done(task), "plan-1-review-1": review() }, { planReviewers: [custom] });
  assert.deepEqual(calls["plan-1-review-1"].model, claude("sonnet", "low"));
});

test("what does not affect the work goes to the builders and the owner, and costs no session and no question", async () => {
  const got = await epic({ "plan-1": done(task), "plan-1-review-1": review(["desirable", "a comma"]) });
  assert.equal(asked.length, 0);
  assert.match(got.plan.repos[0].task, /^build it\n\n.*a comma/s);
  assert.match(got.outline, /a comma/);
});

test("a blocking finding costs a session; taken by the architect after the last review, it stops nothing, found twice or not", async () => {
  await epic({ ...twice, "plan-2-review-1": review(["blocking", "no seam"], ["blocking", "no check"]), "plan-3": accepted(task) });
  assert.equal(asked.length, 0);
  assert.equal(calls["plan-2"].thread.threadId, "plan-1");
  assert.equal(calls["plan-3"].thread.threadId, "plan-1");
  assert.match(calls["plan-2"].brief, /no seam.*Revise the plan.*`replies`/s);
  checkPlanningBriefs("plan-1");
});

test("a blocking finding the architect refuses after the last review goes to the owner with the reply and the plan", async () => {
  await epic({ ...twice, "plan-2-review-1": review(["blocking", "no check"]), "plan-3": done({ ...task, replies: refused("it has one") }) });
  assert.match(asked[0], /it breaks.*it has one.*a day.*no check.*build it/s);
});

test("clarifying the currency neither accepts a dispute nor dismisses the reviewer's finding", async () => {
  for (const next of [task, { ...task, replies: refused("the check exists") }]) {
    const got = await epic({
      ...twice, "plan-2-review-1": review(["blocking", "no check"]),
      "plan-3": done({ ...clarify, replies: refused("the check exists") }), "plan-4": done(next),
    }, {}, [currency, { choice: "stop" }]);
    assert.match(calls["plan-4"].brief, /EUR/);
    assert.equal(asked.length, 2);
    assert.match(asked[0], /Which currency/);
    assert.match(asked[1], /the check exists.*no check/s);
    assert.match(got.stop, /owner ended/);
  }
  await epic({ "plan-1": done(clarify), "plan-2": done(task), "plan-2-review-1": review() }, {}, [currency]);
  assert.match(calls["plan-2-review-1"].brief, /Which currency.*EUR/s);
});

test("no valid answer of a reviewer stops the round before approval or a build, including on a revised plan", async () => {
  let got = await epic({ "plan-1": done(task), "plan-1-review-1": dead }, { approvePlan: true });
  assert.match(got.stop, /no result for review 1/);
  assert.deepEqual(got.log, []);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /plan-1-review-1\/stuck-1.*the provider is down/s);
  choice = null;
  got = await epic({ ...twice, "plan-2-review-1": review(["blocking", " "]) });
  assert.match(got.stop, /no result for review 2/);
  assert.match(asked[0], /findings must have text/);
});

test("a missing result is corrected in the reviewer's thread without asking the architect to plan again", async () => {
  choice = "again";
  const thread = { threadId: "reviewer" };
  const got = await epic({
    "plan-1": done(task),
    "plan-1-review-1": { outcome: "failed", reason: "the agent did not return a result: empty", thread },
    "plan-1-review-1-again": review(),
  });
  assert.deepEqual(got.plan, task);
  assert.deepEqual(calls["plan-1-review-1-again"].thread, thread);
  assert.match(calls["plan-1-review-1-again"].brief, /Submit only the corrected result/);
});

test("only the first reviewer needs to recover, and empty findings count as a review", async () => {
  choice = "again";
  const got = await epic({
    "plan-1": done(task), "plan-1-review-1": dead, "plan-1-review-2": dead, "plan-1-review-1-again": review(),
  }, multiple);
  assert.deepEqual(calls["plan-1-review-1-again"].model, claude("sonnet", "low"));
  assert.deepEqual(got.plan, task);
  assert.match(got.outline, /reviewer 2: Session state unknown.*plan-1-review-2/);
});

test("a milestone that is no work plan, or whose only reviewer gives nothing, ends the planning; without reviewers its task stands", async () => {
  await assert.rejects(milestone({ "milestone-1": done({ ...first, question: "Where?" }) }), /architect gave no result/);
  assert.deepEqual(Object.keys(calls), ["milestone-1"]);
  assert.match(asked[0], /milestone-1\/stuck-1.*Only a work plan carries/s);
  const timeout = { outcome: "failed", reason: "the agent's turn was stopped: timeout" };
  await assert.rejects(milestone({ "milestone-1": done(first), "milestone-1-review-1": timeout }), /no result for review 1/);
  assert.match(asked[0], /milestone-1-review-1\/stuck-1.*timeout/s);
  assert.deepEqual(calls["milestone-1"].model, { instanceId: "codex", model: "gpt-6.3-astra", options: [{ id: "reasoningEffort", value: "high" }] });
  assert.deepEqual(calls["milestone-1-review-1"].model, claude("opus"));
  assert.deepEqual(await milestone({ "milestone-1": done(first) }, { planReviewers: [] }), { ...first, heads: { platform: heads.platform } });
});

test("a milestone with one review of several needs no retry: its task carries the findings, its note the missing reviewer", async () => {
  const m = await milestone({
    "milestone-1": done(first), "milestone-1-review-1": dead, "milestone-1-review-2": review(["desirable", "a comma"]),
  }, multiple);
  assert.equal(asked.length, 0);
  assert.match(m.task, /^the task\n\n.*a comma/s);
  assert.doesNotMatch(m.note, /provider is down/);
  assert.match(m.note, /^n\n\n.*had missing results.*reviewer 1: Session state unknown.*milestone-1-review-1/s);
});

test("a blocking finding on a milestone goes back to its architect's thread, and a refusal to the owner with the task and the pull requests", async () => {
  const m = await milestone({
    "milestone-1": done(first), "milestone-1-review-1": block, "milestone-2": accepted(first),
    "milestone-2-review-1": block, "milestone-3": done({ ...first, replies: refused("it can") }),
  });
  assert.equal(calls["milestone-2"].thread.threadId, "milestone-1");
  assert.match(calls["milestone-2"].brief, /cannot be built.*Revise the task and roadmap.*`replies`/s);
  checkPlanningBriefs("milestone-1");
  assert.match(asked[0], /it can.*cannot be built.*the task.*the pull requests/s);
  assert.equal(m.task, "the task");
});

test("execution details stay out of a published task, and the plan the owner approved reaches the epic, its architect and its reviewer", async () => {
  const input = { approvePlan: true };
  const checked = { review: false, qa: [{ id: "csv", action: "Save CSV" }], e2e: { write: "Check export", run: { mode: "all" } } };
  let m;
  for (const [options, expected] of [
    [{ review: true }, /review=true.*ask the owner.*fresh=false.*no tests/s],
    [{ review: false, fresh: true }, /review=false.*merge automatically.*fresh=true.*withhold/s],
    [checked, /review=false.*merge automatically.*fresh=false.*csv: Save CSV.*Check export.*all tests/s],
  ]) {
    m = await milestone({ "milestone-1": done({ ...first, ...options }), "milestone-1-review-1": review() }, input);
    assert.equal(asked.length, 1);
    for (const text of [asked[0], calls["milestone-1-review-1"].brief]) assert.match(text, expected);
    assert.equal(m.task, first.task);
  }
  let child;
  T3.runs = () => Effect.succeed([]);
  T3.start = fakeStart(({ name }, given) => {
    assert.equal(name, "epic");
    child = given;
    throw new Error("received plan");
  });
  const start = buildOf({
    input: { project: platform, ...input }, settings, setup: { places: {} }, milestone: m,
    id: "p", n: 1, m: "m1", run: { id: "program" }, branch: "program/p",
  });
  await assert.rejects(start("").run(), /received plan/);
  assert.equal(child.task, first.task);
  assert.deepEqual(child.parent.heads, m.heads);
  await assert.rejects(start("/qa1", "Repair", {
    stored: { branch: "epic/earlier", repos: [{ repo: "platform", head: "verified" }] },
  }).run(), /received plan/);
  assert.equal(child.base, "epic/earlier");
  assert.deepEqual(child.parent.heads, { platform: "verified" });
  const got = await epic({ "plan-1": done(task), "plan-1-review-1": review() }, child);
  assert.equal(asked.length, 1);
  for (const text of [asked[0], calls["plan-1"].brief, calls["plan-1-review-1"].brief]) {
    assert.match(text, /autoMerge=true.*csv: Save CSV.*Check export.*all tests/s);
    assert.ok(text.includes(child.parent.plan));
  }
  for (const text of [got.outline, ...got.log, calls["scout-web"].brief]) assert.doesNotMatch(text, /Save CSV/);
});

for (const [name, plan, run, limit] of [["milestone", first, milestone, 3], ["plan", task, epic, 4]]) {
  const what = run === epic ? "an epic" : "a milestone";
  test(`planning ${what} ends with its last turn, a review is answered only in replies, and what the owner leaves is decided without them`, async () => {
    const drafts = Object.fromEntries(Array.from({ length: limit }, (_, i) => [`${name}-${i + 1}`, done(plan)]));
    const unreviewed = { approvePlan: true, planReviewers: [] };
    const revisions = Array.from({ length: limit - 1 }, (_, i) => ({ choice: "answer", reason: `change ${i + 1}` }));
    const last = `${name}-${limit}`;
    await run(drafts, unreviewed, [...revisions, { choice: "approve", expected: ["approve", "stop"] }]);
    assert.equal(asked.length, limit);
    assert.match(asked.at(-1), /last planning turn/);
    for (const [i, { reason }] of revisions.entries()) assert.ok(calls[`${name}-${i + 2}`].brief.includes(reason));
    const open = run({ ...drafts, [last]: done(run === epic ? clarify : { done: false, note: "", question: "Where?" }) }, unreviewed, [...revisions]);
    if (run === epic) assert.match((await open).stop, /no planning turn left/);
    else await assert.rejects(open, /no planning turn left/);
    assert.equal(asked.length, limit - 1);

    const reviewed = {
      [`${name}-1`]: done(plan), [`${name}-1-review-1`]: block,
      [`${name}-2`]: accepted(plan), [`${name}-2-review-1`]: block,
    };
    const question = run === epic ? clarify : { done: false, note: "", question: "Which currency?" };
    // Accepting an earlier review cannot answer the next one, even through a clarification.
    const missing = run({ ...reviewed, [`${name}-3`]: done(question), [`${name}-4`]: done(plan) }, {}, [currency]);
    if (run === epic) assert.match((await missing).stop, /architect gave no result/);
    else await assert.rejects(missing, /architect gave no result/);
    assert.match(asked[1], /Answer this review in replies/);
    for (const field of ["dispute", "risk", "reason", "cost"])
      assert.match(validate(calls[`${name}-3`].returns, { ...plan, replies: [{ ...refused("it can")[0], [field]: " \t" }] }), /Each refusal/);

    for (const replies of [undefined, []]) {
      await run({
        ...reviewed, [`${name}-3`]: done({ ...question, replies: refused("it can") }),
        [`${name}-4`]: done({ ...plan, replies }),
      }, {}, [currency]);
      assert.match(calls[`${name}-4`].brief, /EUR/);
      assert.equal(asked.length, replies ? 1 : 2);
      if (!replies) assert.match(asked[1], /it can.*cannot be built/s);
    }

    // A question withdrawn unanswered is the architect's to decide, and a plan withdrawn stands approved.
    const left = await run({ [`${name}-1`]: done(question), [`${name}-2`]: done(plan) }, unreviewed, [{ withdrawn: true }, { withdrawn: true }]);
    assert.match(calls[`${name}-2`].brief, /^The owner left it unanswered: decide it yourself/);
    assert.equal(asked.length, 2);
    assert.equal((left.plan ?? left).title, plan.title);
  });
}

test("a refusal sent with an invalid plan reaches the owner with the corrected one", async () => {
  await epic({ ...twice, "plan-2-review-1": block, "plan-3": done({ ...task, title: "", replies: refused("it can") }), "plan-4": done(task) });
  assert.match(asked[0], /it can.*cannot be built/s);
});

test("a review's entry in the history lists its blocking and its desirable findings", () => {
  assert.match(reviewEntry(3, { score: 8, findings: [{ weight: "desirable", text: "a comma" }], review: "" }), /^### Round 3, review: 8\/10\nBlocking:\n\(none\)\n\nDesirable:\n- a comma/);
});
