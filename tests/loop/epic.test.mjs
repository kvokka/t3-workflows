// A review loop under an epic, on the stage of lib/test-review-loop.mjs: its handoff to the epic and its board.
import assert from "node:assert/strict";
import { test } from "node:test";
import { records } from "../support/runtime.mjs";
import {
  saved, run, slot, briefs, calls, blocked, done, feedback, pass, clean, green, moved, suggestion, epic,
} from "../support/review-loop.mjs";

let owner; // the answers the owner gives, in order
T3.ask = () => Effect.sync(() => {
  assert.equal(slot, undefined);
  return owner.shift();
});
const { board: rows, declare, unseen } = await import("../../workflows/src/loop/board.mjs");
const pending = { to: "paint", id: "swatches", need: "list", why: "selector" };
const late = { "board-1": { said: "empty", rows: [] } };
const handoffDone = { ...done, requests: [] };
const child = { epic, waited: { run: "parent", key: "child", tag: "art" } };
const linked = { "handoff/0": true };
const simple = {
  "coder-1": { ...handoffDone, report: "For the owner: chose cyan. Verified shades in test.log" },
  "reviewer-1": { ...suggestion, review: "Unverified: printing" },
};

test("only a clean first pass under an epic hands the reports straight to its final author", async () => {
  const direct = await run(simple, linked, child);
  assert.deepEqual(calls, ["coder-1", "ci-1", "reviewer-1"]);
  assert.match(direct.summary, /run=loop-test.*at h with root root-sha.*chose cyan.*test.log.*8\/10.*name the palette.*Unverified: printing/s);
  assert.equal((await saved.get.run()).value.summarized, undefined);
  assert.match(await run(simple, { ...linked, "end-tree": moved }, child), /tree changed/);
  assert.equal(records.get("run-results/loop-test").summary, null);
});

test("a gap in the process, a long report or an answer of the owner takes a summarizer", async () => {
  for (const change of [{ process: ["missing evidence"] }, { report: "long".repeat(750) }]) {
    await run({ ...simple, "coder-1": { ...handoffDone, ...change } }, linked, child);
    assert.ok(calls.includes("summary"));
  }
  owner = [{ value: { choice: "answer", reason: "keep blue" } }];
  await run({ "coder-1": { ...blocked, requests: [] }, "coder-2": handoffDone, "reviewer-2": pass }, linked, child);
  assert.match(briefs.summary, /keep blue/);
});

test("a request that arrives after the first read of the board is answered on the same candidate, which keeps even the last green CI", async () => {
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
  assert.match(await reply({ "confirm-2": { ...clean, branch: "other" } }), /Expected main, found other/);
  const revised = await reply({ "confirm-2": moved, "ci-2": { ...green, ...moved }, "ready-2": moved, "tree-2": moved, "end-tree": moved }, 2);
  assert.deepEqual([revised.head, revised.ciCycles], [moved.head, 2]);
  assert.deepEqual(calls, ["coder-1", "ci-1", "coder-2", "ci-2", "reviewer-2", "summary"]);
  records.delete("epic/art/board");
});

const request = { to: "palette", id: "mix", need: "colours", why: "preview" };
test("opening a round acknowledges no answer: an invalid handoff and a stop of the owner leave it due", async () => {
  await declare("art", "paint", [request], [], []).run();
  await declare("art", "palette", [], [{ from: "paint", id: "mix", status: "done", note: "use blue" }], await rows("art").run()).run();
  const invalid = { ...blocked, question: " ", requests: [request] };
  owner = [{ value: { choice: "stop" } }];
  assert.match(await run({ "coder-1": invalid }, {}, { epic }), /owner ended the run/);
  assert.equal(unseen(await rows("art").run(), "paint").length, 1);
});

test("CI feedback records the answer above as seen by the coder, and a clean confirmation uses that same CI cycle", async () => {
  const confirmed = await run({
    "coder-1": { ...feedback, requests: [request] },
    "coder-2": { ...done, requests: [request] },
    "reviewer-2": pass,
  }, {}, { epic, ciCycles: 1, reviews: 1 });
  assert.match(briefs["coder-1"], /use blue/);
  assert.deepEqual([confirmed.ciCycles, confirmed.reviews, confirmed.head], [1, 1, clean.head]);
  assert.equal(unseen(await rows("art").run(), "paint").length, 0);
});
