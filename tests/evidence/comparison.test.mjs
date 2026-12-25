// The before-and-after pair of a round, with a real loop, Git gate and files. No coder or reviewer may put a different
// pair in place of the one that was tested, reviewed and approved.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { GATE, sandbox } from "../support/repos.mjs";
import { commands, fakeAgent, git, records, validate } from "../support/runtime.mjs";

const { dir: tmp, repo, cleanup } = sandbox("comparison");
after(cleanup);
process.env.TMPDIR = tmp;
const project = repo("export", { branch: "milestone/abc-m1", files: { "t3.json": GATE } });
commands.on = (_file, args) => { assert.notEqual(args[0], "push"); };
T3.subject = () => Effect.void;
T3.stop = (reason) => Effect.fail(new Error(reason));
const loop = (await import("../../workflows/review-loop.mjs")).default;
const { folderFor, inspectPair } = await import("../../workflows/src/evidence/comparison.mjs");
const { builtOf } = await import("../../workflows/src/program/keys.mjs");
const base = git(project, "rev-parse", "HEAD");
git(project, "commit", "-qm", "test: export CSV", "--allow-empty");
const head = git(project, "rev-parse", "HEAD");
const pair = { base, head, format: "txt", description: "Export adds headers" };
beforeEach(() => records.clear());

const capture = (id, files = { "before.txt": "1", "after.txt": "id\n1" }) => {
  const folder = folderFor(id, 1);
  mkdirSync(folder, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, file), text);
  return folder;
};
// One loop whose coder submits `comparison` each round. `review` gives the reviewer's word on it. Without it no review
// may start, and `again` is what the second coder is told of its pair.
const submit = async (id, { comparison = pair, review, again }) => {
  const folder = folderFor(id, 1);
  const sessions = [];
  T3.agent = fakeAgent((name, { brief, returns }) => {
    sessions.push(name);
    if (name.startsWith("coder-")) {
      assert.ok(brief.includes(folderFor(id, Number(name.slice(6)))));
      if (name === "coder-2") assert.match(brief, again);
      assert.doesNotMatch(brief, /publishComparison/);
      const value = { status: "done", observations: [], report: "PRIVATE", comparison };
      assert.match(validate(returns, { ...value, comparison: { ...pair, description: "/home/private" } }), /spaces and , \. : ! \? …/);
      return { outcome: "done", value };
    }
    if (name === "reviewer-1") {
      for (const text of [pair.description, base, head, folder + "/before.txt", folder + "/after.txt", "publishComparison"])
        assert.ok(brief.includes(text), text);
      assert.doesNotMatch(brief, /before-after:before-after/);
      return { outcome: "done", value: { findings: [], observations: [], score: 10, review: "", publishComparison: review() } };
    }
    assert.equal(name, "summary");
    assert.ok(!brief.includes(folder));
    return { outcome: "done", value: { summary: "Export" } };
  });
  try {
    return await loop.body({ project, worktree: project, thread: "owner", base, task: "Export", reviews: 1, ciCycles: 1 }, { id }).run();
  } finally {
    await loop.onEnd({ project }, { id, outcome: "completed" }).run();
    assert.equal(sessions.includes("reviewer-1"), !!review);
  }
};
const refuses = async (id, options, reason) => {
  await assert.rejects(submit(id, options), reason);
  const result = records.get("run-results/" + id);
  assert.equal(result.comparison, undefined);
  return result;
};

test("an approved pair is named to the owner without the coder's report and reaches the program's build", async () => {
  const folder = capture("approved");
  const passed = await submit("approved", { review: () => true });
  const notice = records.get("notifications/owner/approved/notify");
  assert.ok(notice.includes(folder + "/before.txt") && notice.includes(folder + "/after.txt"));
  assert.doesNotMatch(notice, /PRIVATE/);
  const build = await builtOf({ id: "approved", workflow: "review-loop", key: "abc/m1", status: "completed" }, "program", project).run();
  assert.equal(build.repos[0].comparison.head, head);
  assert.deepEqual(build.repos[0].comparison, passed.comparison);
});

test("a pair the reviewer does not approve ends the run without a comparison", async () => {
  capture("private");
  await refuses("private", { review: () => false }, /did not approve/);
});

test("a file that changes after the coder submitted the pair ends the run without a comparison", async () => {
  const folder = capture("tampered");
  // The run fails at its last step, which stores no result.
  await assert.rejects(submit("tampered", { review: () => {
    writeFileSync(join(folder, "after.txt"), "id\n2");
    return true;
  } }), /changed after submission/);
  assert.ok(!records.has("run-results/tampered"));
});

test("a pair at a head that was not tested is refused twice, before any review", async () => {
  capture("wrong");
  await refuses("wrong", { comparison: { ...pair, head: "a".repeat(40) }, again: /tested revisions/ }, /Invalid evidence twice/);
});

test("a pair with a missing file is refused twice, and the outcome names no temporary path", async () => {
  capture("missing", { "before.txt": "1" });
  const result = await refuses("missing", { again: /ENOENT.*after.txt/ }, /Invalid evidence twice/);
  assert.ok(!result.outcome.includes(tmp));
});

test("a link in place of a file is no comparison", async () => {
  const folder = capture("linked", { "before.txt": "1" });
  symlinkSync("before.txt", join(folder, "after.txt"));
  await assert.rejects(inspectPair(folder, pair, base, head).run(), /regular comparison file/);
});
