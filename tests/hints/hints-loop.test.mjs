// The hints of whole review loops, alone and in a wave of an epic: played agents, and the project's CI run for real.
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { beforeEach, test } from "node:test";
import {
  book, commit, confirm, firstId, journal, last, learn, more, project, recall, repo, report, session, stage, task, write,
} from "../support/hints.mjs";
import { commands, fakeAgent, fakeStart, git, records } from "../support/runtime.mjs";

const { loopsOf } = await import("../../workflows/src/epic/loops.mjs");
const { claim } = await import("../../workflows/src/runs/ownership.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");
const loop = (await import("../../workflows/review-loop.mjs")).default;

const lint = { ...report, when: "Lint the acceptance module", action: "Run cargo clippy manually." };
const pass = { score: 10, review: "", findings: [], observations: [] };
const done = (value) => ({ outcome: "done", value });
let briefs; // name of a session -> what it was told, in the order of the sessions
// The sessions of a run by their names, each with its result or a function of its brief that gives it.
const play = (sessions) => {
  briefs = {};
  T3.agent = fakeAgent((name, { brief }) => {
    assert.ok(name in sessions, `unexpected session ${name}`);
    briefs[name] = brief;
    const session = sessions[name];
    return typeof session === "function" ? session(brief) : session;
  });
};
beforeEach(() => {
  stage();
  commands.threads = {};
  commands.runs = {};
});

test("a hint that a loop of an epic offers is in the brief of the next loop that runs alone in the repository, unconfirmed", async () => {
  const platform = repo("platform", { files: { "engineering/laws/tests.md": "Test each filter." } });
  write(".engineering-principles.toml", 'platform = "o/platform"\nplatformPath = "../platform"\n');
  const base = commit("connect the platform");
  const branch = "epic/filters";
  git(platform, "switch", "-qc", branch);
  const place = `${project}-epic`;
  git(project, "worktree", "add", "-qb", branch, place);
  play({
    "coder-1": () => {
      write("feature", "a filter", place);
      commit("feature", place);
      return done({ status: "done", report: "built", observations: [report], requests: [] });
    },
    "reviewer-1": done(pass),
  });
  commands.runs.epic = { run: { endedAt: null }, steps: [] };
  await claim(place, { id: "epic" }).run();
  records.set("run-settings/epic", settingsFrom("", "settings.toml"));
  // The loop that the wave starts runs when the wave first looks at it.
  let child;
  T3.start = fakeStart(({ name: workflow }, input, { key }) => {
    child = { input, row: { id: "child", workflow, key, title: "", status: "completed", endedAt: 1 } };
    return { runId: "child" };
  });
  T3.runs = () => Effect.gen(function* () {
    if (!child) return [];
    if (child.input) yield* loop.body(child.input, { id: "child" });
    child.input = null;
    return [child.row];
  });
  const { wave } = loopsOf({
    input: {}, run: { id: "epic" }, refs: {}, id: "epic", branch, headline: "Filters",
    plan: { seams: [] }, planned: git(platform, "rev-parse", "HEAD"), repos: { app: { path: project } },
    places: { platform: { path: platform }, app: { path: place, base } },
    last: {}, tickets: {}, working: ["app"], log: [], end: (reason) => Effect.fail(new Error(reason)),
  });
  assert.deepEqual(await wave("loops", { app: "Build the filter" }).run(), []);
  git(project, "merge", "-q", "--ff-only", branch);

  play({ "coder-1": done({ status: "done", report: "", observations: [] }), "reviewer-1": done(pass), summary: done({ summary: "done" }) });
  await loop.body({ project, task }, { id: "alone" }).run();
  for (const name of ["coder-1", "reviewer-1"]) assert.match(briefs[name], /child\/coder-1\/1@/);
  assert.equal(book().notes[0].confirmations.length, 0);
});

test("every session of a round, its retries included, looks hints up and has its observations recorded, and the end of the run leaves its offers and drops its receipt", async () => {
  // The loop is given another spelling of the project's path than the sessions that read its hints.
  symlinkSync(project, `${project}-alias`);
  const input = { project: `${project}-alias`, task: `${task}. Its CI printed ${more}`, reviews: 1 };
  commands.threads.lost = { threadId: "lost", status: "failed", activeRunId: null };
  const cut = { outcome: "failed", reason: "the agent's turn was cut short: failed", thread: { threadId: "lost" } };
  play({
    "coder-1": cut,
    "coder-1-again": done({ status: "done", report: "", observations: [report] }),
    "reviewer-1": cut,
    "reviewer-1-again": (brief) => {
      assert.match(brief, /retry\/coder-1-again\/1@/);
      const hint = firstId(brief.split("<hints>\n")[1].split("\n</hints>")[0]);
      return done({ ...pass, observations: [confirm(hint, more), lint, confirm(hint)] });
    },
    summary: done({ summary: "done" }),
  });
  await loop.body(input, { id: "retry" }).run();
  assert.deepEqual(Object.keys(briefs), ["coder-1", "coder-1-again", "reviewer-1", "reviewer-1-again", "summary"]);
  assert.deepEqual([...journal.keys()].filter((name) => name.startsWith("hints-")),
    ["hints-coder-1", "hints-coder-1-again", "hints-reviewer-1", "hints-reviewer-1-again"]);
  assert.deepEqual(journal.get("lessons-reviewer-1-again"), { proposed: 3, accepted: 2, rejected: 1, confirmed: 1, reused: 0, withdrawn: 0 });
  assert.ok(records.has("review-loop/receipt/retry"));
  await loop.onEnd(input, { id: "retry", outcome: "completed" }).run();
  assert.ok(!records.has("review-loop/receipt/retry"));
  const read = await recall(session("reader"));
  for (const source of [/retry\/coder-1-again\/1@/, /retry\/reviewer-1-again\/2@/]) assert.match(read, source);
});

test("a cancelled run leaves the offer nobody confirmed to a later run", async () => {
  assert.equal((await learn(session("ended"), [{ ...lint, evidence: last }])).accepted, 1);
  commands.runs.ended = { steps: [] };
  await loop.onEnd({ project, task }, { id: "ended", outcome: "cancelled" }).run();
  assert.ok(!records.has("review-loop/receipt/ended"));
  assert.match(await recall(session("later", { query: "Lint the acceptance module" })), /ended\/coder-1\/1@/);
});
