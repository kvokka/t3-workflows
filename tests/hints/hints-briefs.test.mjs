// Which hints the sessions of a loop and of the planning get in their briefs: played agents over a temporary project.
import assert from "node:assert/strict";
import { basename } from "node:path";
import { beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { commit, learn, project, recall, report, rowsOf, session, stage, write } from "../support/hints.mjs";
import { forgetLooks } from "../support/records.mjs";
import { provenTo } from "../support/repos.mjs";
import { beforeStep, commands, fakeAgent, git, records, replay } from "../support/runtime.mjs";

const { planOf } = await import("../../workflows/src/epic/plan.mjs");
const { architect } = await import("../../workflows/src/program/architect.mjs");
const { architectOf } = await import("../../workflows/src/planning/review.mjs");
const { readPrompts } = await import("../../workflows/src/sessions/prompts.mjs");
const { settingsOf } = await import("../../workflows/src/settings/run.mjs");
T3.stop = (reason) => Effect.succeed(reason);
const workflow = (await import("../../workflows/review-loop.mjs")).default;

fakeGitHub("https://github.com/o/app"); // the program's issue, on which nobody wrote
const run = { id: "trial" };
const task = "Build the order screen";
const branch = "main";
const settings = await settingsOf({}, run).run();
const proof = ["select integration", "select acceptance", "select regression", "select example"];
const offer = (symptom) => ({
  ...report, when: "Filtering checks", symptom, action: "Try a targeted filter", files: ["runner.sh"], evidence: proof[0],
});
const offers = ["No fixtures", "Lost ledger", "Currency mismatch"].map(offer);
const done = (value) => ({ outcome: "done", value });

const briefs = new Map();
const section = (name) => briefs.get(name).split("<hints>\n")[1].split("\n</hints>")[0];
beforeEach(() => {
  stage();
  provenTo(project, branch);
  briefs.clear();
  write("runner.sh", proof.join("\n"));
  commit("add the runner");
});
const runOf = (id) => session(id, { query: "runner.sh" });
const confirmed = async (id, evidence) => {
  const who = runOf(id);
  const rows = rowsOf(await recall(who));
  await learn(who, rows.map((hint) => ({ kind: "confirm", id: hint.id, evidence })), "reviewer-1");
};
// The run `origin` offers the hints, and each of `runs` confirms them by a line of its own.
const shared = async (items, ...runs) => {
  await learn(runOf("origin"), items);
  for (const [i, id] of runs.entries()) await confirmed(id, proof[i + 1]);
};

// The planning of a milestone by a loop or by an epic, and that of an epic, in the only repository: the hints the
// architect was given, and what the planning gave back.
let unstarted; // a session that fails to start
const planners = () => {
  const plan = { title: "Build", criteria: ["Orders listed"], shared: "", seams: [], repos: [{ repo: "platform", task, done: "Orders listed" }] };
  const results = {
    "scout-platform": { involved: true, digest: "orders" }, "plan-1": plan,
    "milestone-1": { done: false, title: "Orders", task, note: "" },
  };
  T3.agent = fakeAgent((name, { brief }) => {
    briefs.set(name, brief);
    if (name === unstarted) return { outcome: "failed", reason: "the agent could not be started: no seat" };
    return done(results[name.replace(/-again$/, "")]);
  });
};
const planning = { run, settings, refs: {}, branch, headline: "Orders" };
const milestone = async (loop) => {
  forgetLooks();
  planners();
  const head = git(project, "rev-parse", "HEAD");
  const result = await architect({
    ...planning, endIfClosed: () => Effect.void, input: { project, goal: `${task} with fixtures`, planReviewers: [] }, n: 1, issue: `https://github.com/o/${basename(project)}/issues/1`,
    prompts: await readPrompts("program", ["milestone", "by-loop", "by-epic", "stand"], "English").run(),
    setup: { places: { platform: project }, planning: { platform: head }, bases: { platform: head }, repos: {}, loop, worktree: project, heads: { platform: head } },
  }).run();
  return { hints: section("milestone-1"), result };
};
const epic = async () => {
  forgetLooks();
  planners();
  const platform = { path: project, base: git(project, "rev-parse", "HEAD") };
  const log = [];
  const result = await planOf({
    ...planning, endIfClosed: () => Effect.void, input: { project, planReviewers: [] }, task: `${task} with fixtures`, names: ["platform"], repos: { platform }, places: { platform },
    prompts: await readPrompts("epic", ["scout", "architect"], "English").run(),
    about: () => "", inRepo: () => ({}), worktrees: () => Effect.void, log,
  }).run();
  return { hints: section("plan-1"), result: [result, log] };
};

test("each session of a loop gets the hints for what came up since the one before, nothing of the CI's output is stored with them, and a replay repeats the briefs", async () => {
  const mark = "private-diagnostic";
  write("check.sh", `test -e ledger.ts || { echo currency; echo "error: fixtures ${mark}"; exit 1; }`);
  write("t3.json", '{"scripts":[{"name":"ci","command":"sh check.sh"}]}');
  commit("add the checks");
  await shared(offers);
  const saved = replay();
  let again = false;
  T3.agent = fakeAgent((name, { brief }) => {
    if (again) assert.equal(brief, briefs.get(name));
    briefs.set(name, brief);
    if (name === "coder-2" && !again) {
      write("ledger.ts", "total");
      commit("total the ledger");
    }
    const findings = name === "reviewer-2" ? [
      { weight: "blocking", text: "Wrong currency" }, { weight: "desirable", text: "Update fixtures" },
    ] : [];
    return done(name === "summary" ? { summary: "done" } : name.startsWith("coder")
      ? { status: "done", report: "done", observations: [] }
      : { score: 10, findings, review: "", observations: [] });
  });
  const play = () => saved.run(workflow.body({ project, task }, run));
  await play();
  assert.deepEqual([...briefs.keys()], ["coder-1", "coder-2", "reviewer-2", "coder-3", "reviewer-3", "summary"]);
  assert.equal(section("coder-1"), "(none)");
  assert.match(section("coder-2"), /No fixtures/);
  assert.doesNotMatch(section("coder-2"), /Currency|private-diagnostic/);
  assert.match(section("reviewer-2"), /Lost ledger/);
  assert.doesNotMatch(section("reviewer-2"), /No fixtures/);
  assert.match(section("coder-3"), /Currency mismatch/);
  assert.doesNotMatch(section("coder-3"), /No fixtures/);
  for (const name of ["coder-1", "reviewer-2"]) assert.match(briefs.get(name), /hints applicable to that subtask\s+and leave out the others.*unverified/s);
  assert.doesNotMatch(briefs.get("summary"), /Try a targeted filter/);
  assert.ok(!JSON.stringify([...records]).includes(mark));
  assert.ok(!JSON.stringify(saved.journal.get("hints-coder-2")).includes(mark));

  write("runner.sh", "no longer valid");
  again = true;
  for (const name of briefs.keys()) saved.sessions.add(name);
  await play();
});

test("an architect gets a hint once two runs beside its own confirmed it, as a row without its action, whoever builds the milestone", async () => {
  await shared(offers, "origin", "second");
  assert.equal((await milestone(true)).hints, "(none)");
  await confirmed("third", proof[3]);
  const { hints, result } = await milestone(true);
  assert.ok(hints.length <= 1400);
  assert.equal(rowsOf(hints).length, 3);
  assert.deepEqual(rowsOf(hints)[0], {
    repo: "platform", symptom: "No fixtures", when: "Filtering checks", files: ["runner.sh"], confirmations: 2,
  });
  assert.doesNotMatch(JSON.stringify(result), /Lost ledger/);
  assert.equal((await milestone(false)).hints, hints);
});

test("the architects of an epic and of a milestone get the same lasting hints, and nothing else of the planning has them", async () => {
  await shared([offer("Repeated omission"), { ...offer("Passing failure"), transient: true }], "origin", "next", "later");
  const { hints, result } = await epic();
  assert.match(hints, /Repeated omission/);
  assert.equal(hints, (await milestone(false)).hints);
  assert.doesNotMatch(briefs.get("plan-1"), /Passing failure|Try a targeted filter|select example|coder-1/);
  assert.doesNotMatch(JSON.stringify([briefs.get("scout-platform"), result]), /Repeated omission/);
});

test("an architect gets the hints that hold at its start, whatever comes between the lookup and that", async () => {
  await shared([offer("Repeated omission")], "origin", "next", "later");
  const { ask, step } = T3;
  T3.ask = () => Effect.succeed({ value: { choice: "again" } });
  try {
    for (const plan of [milestone, epic]) for (const later of [false, true]) {
      const name = plan === epic ? "plan-1" : "milestone-1";
      unstarted = name;
      const [[key, value]] = [...records].filter(([, { notes }]) => notes);
      beforeStep(`${name}-again/checkout`, () => {
        write("ROADMAP.md", `${name} ${later}`);
        commit("docs: plan");
        if (later) records.set(key, { ...value, notes: value.notes.map((n) => ({ ...n, withdrawn: [{ head: n.head, branch: n.branch }] })) });
      });
      const { hints } = await plan(false);
      assert.match(hints, /Repeated omission/);
      if (later) assert.equal(section(`${name}-again`), "(none)");
      else assert.match(section(`${name}-again`), /Repeated omission/);
      T3.step = step;
      records.set(key, value);
    }
  } finally {
    unstarted = undefined;
    Object.assign(T3, { ask, step });
  }
});

test("an offer of the same hint from another branch keeps none that has ended, and has confirmations of its own", async () => {
  await shared([offer("Repeated omission")], "origin", "next", "later");
  const [[key, value]] = [...records].filter(([, { notes }]) => notes);
  const [note] = value.notes;
  const { step } = T3;
  for (const [other, expected] of [[[], null], [note.confirmations.slice(0, 1), null], [[...note.confirmations, { ...note.confirmations[0], run: "another", proof: "0" }], 4]]) {
    beforeStep("milestone-1/hints", () => records.set(key, { ...value, notes: [{ ...note, expires: 1 }, { ...note, id: "f".repeat(16), run: "sibling", confirmations: other }] }));
    const [row] = rowsOf((await milestone(false)).hints);
    assert.equal(row?.confirmations ?? null, expected);
    T3.step = step;
    records.set(key, value);
  }
});

test("the plan of an architect that has begun with a selection gets the hints that hold then as well", async () => {
  const sent = [];
  T3.agent = fakeAgent((name, { brief, thread }) => { sent.push([name, thread?.threadId, brief]); return { ...done("done"), thread: { threadId: "architect" } }; });
  commands.threads.architect = { threadId: "architect", status: "completed", activeRunId: null, updatedAt: new Date(Date.now() - 6000).toISOString() };
  commands.runs.selecting = { run: { runId: "selecting", status: "running", endedAt: null }, steps: [] };
  const checkout = { worktree: project, branch, at: { head: git(project, "rev-parse", "HEAD"), dirty: 0 } };
  const turn = architectOf({ runId: "selecting", cwd: project, where: "" }, "the architect", { project, client: "codex", preset: "architect", checkout, next: [] });
  await turn("select-1", Schema.String, "Select.").run();
  turn.lead({ what: "hints", text: "<hints>\na lead\n</hints>", now: () => Effect.succeed("<hints>\n(none)\n</hints>") });
  await turn("plan-1", Schema.String, "Plan.\n<hints>\na lead\n</hints>").run();
  assert.deepEqual(sent[1], ["plan-1", "architect", "Plan.\n<hints>\n(none)\n</hints>"]);
});

test("planning goes without a hint whose file changed or that a run withdrew", async () => {
  await shared([offer("Repeated omission")], "origin", "next", "later");
  write("runner.sh", "changed");
  commit("change the runner");
  assert.equal((await milestone(false)).hints, "(none)");
  write("runner.sh", proof.join("\n"));
  commit("restore the runner");
  assert.match((await milestone(false)).hints, /Repeated omission/);
  const retract = runOf("withdraw");
  const [note] = rowsOf(await recall(retract, "coder-1"));
  await learn(retract, [{ kind: "withdraw", id: note.id, evidence: "not applicable" }]);
  assert.equal((await milestone(false)).hints, "(none)");
});

test("a corrected result counts for the hints its thread was shown, and evidence from its brief or the owner's words confirms none", async () => {
  T3.ask = (name) => Effect.succeed({ value: name.startsWith("owner-")
    ? { choice: "stop" } : { choice: "again", reason: proof[3] } });
  for (const evidence of proof.slice(1)) {
    records.clear();
    const id = "repair";
    await learn(runOf(id), offers, "previous");
    const notes = () => [...records.values()].find((row) => row.notes).notes;
    const hidden = notes().find((h) => h.symptom === "Currency mismatch").id;
    T3.agent = fakeAgent((name, { brief, thread }) => {
      if (name === "summary") return done({ summary: "done" });
      if (name === "coder-1") {
        briefs.set(name, brief);
        assert.doesNotMatch(section(name), /Currency/);
        return { outcome: "failed", thread: { threadId: "original" }, reason: "the agent did not return a result: missing" };
      }
      assert.equal(thread.threadId, "original");
      assert.match(brief, /select example/);
      const [first, second] = rowsOf(section("coder-1"));
      const withdraw = (id) => ({ kind: "withdraw", id, evidence: "The runner changed" });
      return done({
        status: "blocked", question: "Proceed?", report: "",
        observations: [withdraw(first.id), withdraw(hidden), { kind: "confirm", id: second.id, evidence }],
      });
    });
    await workflow.body({ project, task: `Check fixtures and ledger. ${proof[2]}` }, { id }).run();
    const { name, counts } = records.get(`review-loop/receipt/${id}`);
    assert.equal(name, "lessons-coder-1-again");
    assert.equal(counts.withdrawn, 1);
    assert.equal(notes().find((h) => h.id === hidden).withdrawn.length, 0);
    assert.equal(counts.confirmed, Number(evidence === proof[1]));
  }
});
