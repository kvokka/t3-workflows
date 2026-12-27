// A loop as a part of an epic: how its sessions start, what it hands back to the epic, and the board where repositories
// ask each other.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  blocked, briefs, calls, clean, edited, done, epic, feedback, green, moved, owner, parent, pass, run, saved, suggestion,
} from "../support/review-loop.mjs";
import { records } from "../support/runtime.mjs";

const { board, declare, unseen } = await import("../../workflows/src/loop/board.mjs");
const child = { parent };
const handoffDone = { ...done, requests: [] };
const simple = {
  "coder-1": { ...handoffDone, report: "For the owner: chose cyan. Verified shades in test.log" },
  "reviewer-1": { ...suggestion, review: "Unverified: printing" },
};

test("every new session names its preset and the revisions its parent chose, and a thread that goes on gets neither", async () => {
  const refs = "/scratch/refs/paint.toml";
  const process = ["missing evidence"];
  owner.answers = [{ value: { choice: "again" } }];
  await run({ "coder-1": { ...blocked, question: " ", requests: [] }, "coder-1-again": { ...handoffDone, process }, "reviewer-1": pass },
    {}, { parent: { ...parent, refs } });
  assert.deepEqual(calls, ["coder-1", "coder-1-again", "ci-1", "reviewer-1", "summary"]);
  for (const [name, preset, starts] of [["coder-1", "coder", "# "], ["reviewer-1", "coder", "You work in a copy"], ["summary", "utility", "# "]])
    assert.ok(briefs[name].startsWith(`[EP: ${preset}]\n[EP refs: ${refs}]\n${starts}`), name);
  assert.match(briefs["coder-1-again"], /^Do not redo the work/);
  await run(simple, {}, child);
  assert.match(briefs["coder-1"], /^\[EP: coder\]\n# /);
});

test("only a clean first pass under an epic hands the reports straight to its final author", async () => {
  const direct = await run(simple, {}, child);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1"]);
  assert.match(direct.summary, /run=loop-test.*at h\n.*chose cyan.*test.log.*8\/10.*name the palette.*Unverified: printing/s);
  assert.equal((await saved.get.run()).value.summarized, undefined);
  assert.match(await run(simple, { "end-tree": moved }, child), /tree changed/);
  assert.equal(records.get("run-results/loop-test").summary, null);
});

test("a gap in the process, a long report, earlier work or an answer of the owner takes a summarizer", async () => {
  for (const change of [{ process: ["missing evidence"] }, { report: "long".repeat(750) }]) {
    await run({ ...simple, "coder-1": { ...handoffDone, ...change } }, {}, child);
    assert.ok(calls.includes("summary"));
  }
  await run(simple, {}, { parent: { ...parent, begun: "stash@{0}" } });
  assert.ok(calls.includes("summary"));
  owner.answers = [{ value: { choice: "answer", reason: "keep blue" } }];
  await run({ "coder-1": { ...blocked, requests: [] }, "coder-2": handoffDone, "reviewer-2": pass }, {}, child);
  assert.match(briefs.summary, /keep blue/);
});

test("a request that arrives after the first read of the board is answered on the same candidate, which keeps even the last green CI", async () => {
  const refused = { ...handoffDone, answers: [{ from: "client", id: "swatches", status: "refused", note: "Use the palette" }] };
  const reply = async (results = {}, ciCycles = 1, answer = refused) => {
    records.clear();
    await declare(epic.id, "client", [{ to: "paint", id: "swatches", need: "list", why: "selector" }], [], []).run();
    return run({ "coder-1": handoffDone, "coder-2": answer, "reviewer-2": pass },
      { "board-1": { said: "empty", rows: [] }, ...results }, { ...child, ciCycles });
  };
  assert.equal((await reply()).ciCycles, 1);
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "reviewer-2", "summary"]);
  assert.match(briefs["coder-2"], /Answer the requests.*swatches/);
  assert.match(briefs["reviewer-2"], /refused: Use the palette/);
  assert.equal(briefs["reviewer-2"].split("ci.log").length, 2);
  assert.match(await reply({}, 1, handoffDone), /reply limit reached.*swatches/);
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "summary"]);
  for (const results of [
    { "candidate-2": edited }, { "candidate-2": moved }, { "gate-2": { outcome: "done", value: { ci: "new", budgets: { ci: 900, test: 20 } } } },
  ]) assert.match(await reply(results), /CI limit reached/);
  assert.match(await reply({ "gate-2": { outcome: "failed", reason: "invalid gate" } }), /invalid gate/);
  assert.match(await reply({ "candidate-2": { ...clean, branch: "other" } }), /Expected main, found other/);
  const revised = await reply({ "candidate-2": moved, "ci-2": { ...green, ...moved }, "ready-2": moved, "tree-2": moved, "end-tree": moved }, 2);
  assert.deepEqual([revised.head, revised.ciCycles], [moved.head, 2]);
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "ci-2", "reviewer-2", "summary"]);
});

// A request of this repository that its neighbour has answered, not yet shown to its coder.
const request = { to: "palette", id: "mix", need: "colours", why: "preview" };
const answered = async () => {
  await declare(epic.id, epic.repo, [request], [], []).run();
  await declare(epic.id, "palette", [], [{ from: epic.repo, id: "mix", status: "done", note: "use blue" }], await board(epic.id).run()).run();
};
const due = async () => unseen(await board(epic.id).run(), epic.repo).length;
test("opening a round acknowledges no answer: an invalid handoff and a stop of the owner leave it due", async () => {
  await answered();
  owner.answers = [{ value: { choice: "stop" } }];
  assert.match(await run({ "coder-1": { ...blocked, question: " ", requests: [request] } }, {}, child), /owner ended the run/);
  assert.equal(await due(), 1);
});

test("CI feedback records an answer as seen by the coder, and a clean confirmation uses that same CI cycle", async () => {
  await answered();
  const confirmed = await run({
    "coder-1": { ...feedback, requests: [request] },
    "coder-2": { ...done, requests: [request] },
    "reviewer-2": pass,
  }, {}, { ...child, ciCycles: 1, reviews: 1 });
  assert.match(briefs["coder-1"], /use blue/);
  assert.deepEqual([confirmed.ciCycles, confirmed.reviews, confirmed.head], [1, 1, clean.head]);
  assert.equal(await due(), 0);
});
