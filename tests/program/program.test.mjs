// Whom a cancelled run of a program tells, the parts of the key of a run, the branch each build works on, and the name
// of a test on a shell line.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { commands, records, refused } from "../support/runtime.mjs";

after(sandbox("program").cleanup);

// A run cancelled before its issue was pinned: T3 shows no step of it, GitHub is out and no other command prints.
T3.runs = () => Effect.succeed([]);
commands.on = (file, args) => {
  if (file === "t3") return assert.equal(args[0], "workflow"), { run: {}, steps: [] };
  return file === "gh" ? refused() : "";
};

const { attemptOf, branchOf } = await import("../../workflows/src/program/keys.mjs");
const program = (await import("../../workflows/program.mjs")).default;
const { quoted } = await import("../../workflows/src/engine/exec.mjs");

test("a cancelled run tells the thread that started it once, and records that it ended idle", async () => {
  const ended = (outcome, input = {}) => program.onEnd({ project: "/repo", goal: "g", ...input }, { id: "0f1e2d3c4b5a6978", outcome, reason: "why" }).run();
  await ended("cancelled", { thread: "origin" });
  const key = "notifications/origin/0f1e2d3c4b5a6978/cancelled";
  assert.match(records.get(key), /was cancelled\n\nwhy[^]*"program": "0f1e2d3c"/);
  await ended("cancelled", { thread: "origin" });
  await ended("cancelled");
  await ended("stopped", { thread: "other" });
  assert.deepEqual([...records.keys()].filter((k) => k.startsWith("notifications/")), [key]);
  assert.equal(records.get("cancellation/0f1e2d3c4b5a6978"), "idle");
});

test("the key of a run gives its milestone, its attempt and its build after QA", () => {
  assert.deepEqual(attemptOf("a1b2c3d4/m19"), { n: 19, attempt: 1, qa: 0 });
  assert.deepEqual(attemptOf("a1b2c3d4/m19.2"), { n: 19, attempt: 2, qa: 0 });
  assert.deepEqual(attemptOf("a1b2c3d4/m19.2/qa1"), { n: 19, attempt: 2, qa: 1 });
  assert.deepEqual(attemptOf("a1b2c3d4/m7.12"), { n: 7, attempt: 12, qa: 0 });
  assert.throws(() => attemptOf("a1b2c3d4/loop/platform"));
});

test("an epic builds on a branch of its own, a loop on the branch of its milestone's attempt", () => {
  const built = (workflow, key) => branchOf({ workflow, id: "0f1e2d3c4b5a6978", key });
  assert.equal(built("epic", "p/m19"), "epic/0f1e2d3c");
  assert.equal(built("review-loop", "p/m19"), "milestone/p-m19");
  assert.equal(built("review-loop", "p/m19.2/qa1"), "milestone/p-m19-2");
});

test("the name of a test is quoted for the shell", () => {
  assert.equal(quoted("deploy_gcp"), "'deploy_gcp'");
  assert.equal(quoted("a'; rm -rf ~ #"), `'a'\\''; rm -rf ~ #'`);
});
