// The planning of an epic over many repositories: the architect selects those to scout, asks the owner and plans again,
// and an epic goes on from the answers of the one before it.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { GATE, mapOf, sandbox } from "../support/repos.mjs";
import { fakeAgent, fakeStart, git, records, replay } from "../support/runtime.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const { default: epic } = await import("../../workflows/epic.mjs");
const { begunBy } = await import("../../workflows/src/commands/resume.mjs");
const { step } = T3;
beforeEach(() => { T3.step = step; }); // replay() puts its own in place

const head = (cwd) => git(cwd, "rev-parse", "HEAD");
const commit = (cwd, file, text) => {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", "change");
  return head(cwd);
};
// The checkouts of a platform and `members`, by their names, in a folder of their own that outlives the test.
const folders = [];
after(() => { for (const cleanup of folders) cleanup(); });
const product = (...members) => {
  const { repo, cleanup } = sandbox("scout");
  folders.push(cleanup);
  return Object.fromEntries(["platform", ...members].map((name) => [name, repo(name, {
    origin: true,
    files: { "t3.json": GATE, ...(name === "platform" && { "engineering/platform.toml": mapOf(...members) }) },
  })]));
};
const plan = { title: "build", shared: "", criteria: ["1. Built"], seams: [], repos: [{ repo: "b", task: "build", done: "built" }] };
const answer = (value) => value ? { outcome: "done", value } : { outcome: "failed", reason: "no session" };
const digest = (name) => ({ involved: true, digest: name });

test("a gate repaired only in the working files does not pass for the committed project, before any session", async () => {
  const { platform, b } = product("b");
  commit(b, "t3.json", "{}");
  writeFileSync(join(b, "t3.json"), GATE);
  T3.agent = fakeAgent((name) => assert.fail(`unexpected session ${name}`));
  await assert.rejects(epic.body({ project: platform, task: "build" }, { id: "nocheck" }).run(), /b at .*t3.json has no script named ci/);
  assert.equal(git(platform, "branch", "--list", "epic/nocheck"), "");
});

test("a stop at the next question leaves no commits, stashes or loops to recover, only the answers given", async () => {
  const { platform } = product("b");
  const id = "deadbeef0001";
  const { agent, journal, run } = replay();
  T3.agent = agent((name) => answer(name.startsWith("scout-") ? digest(name)
    : { ...plan, repos: [], question: name === "plan-1" ? "Who owns the missing guide?" : "Should b publish it?" }));
  T3.ask = (name) => Effect.succeed({ value: name === "owner-1"
    ? { choice: "answer", reason: "Use b for the private guide" } : { choice: "stop" } });
  T3.runs = () => Effect.succeed([]);
  T3.start = () => assert.fail("a loop was started");
  const interrupted = () => run(epic.body({ project: platform, task: "build" }, { id }));
  await assert.rejects(interrupted(), /owner ended the run at the plan/);
  // Replay the write itself as if its reply had been lost.
  assert.ok(journal.delete("keep-answer-1"));
  await assert.rejects(interrupted(), /owner ended the run at the plan/);
  await epic.onEnd({}, { id, outcome: "stopped" }).run();
  const begun = await begunBy(platform, [id], "resume").run();
  assert.match(begun.planAnswers, /Who owns the missing guide\?.*Use b for the private guide/s);
  assert.equal(records.get(`epic/${id}/answers`), begun.planAnswers);
  assert.deepEqual(begun.repos, {});
});

// One epic over seven repositories, begun from earlier work, that the scenarios below look at. It keeps each call of a
// session or of the owner in order (`calls`, by name in `seen`), the input of its loop, and the commit `b` started
// from. The main checkouts of `b` and of the platform move while it plans.
const law = "engineering/laws/test.md";
const begun = {
  common: "private owner decision", repos: { a: "private A", b: "private B", c: "private C" },
  planAnswers: "- Asked about the guide\n  The owner answered: Use b for the private guide",
};
const story = async () => {
  const paths = product("a", "b", "c", "d", "e", "f");
  const { platform, a, b } = paths;
  const base = head(b);
  writeFileSync(join(a, "t3.json"), "{}");
  const calls = [], runs = [];
  let loop, planned;
  const answers = {
    "select-1": { repos: ["unknown"] },
    "select-2": { repos: ["a"] },
    "plan-1": { ...plan, repos: [], question: "Who owns the missing guide?" },
    "plan-2": { ...plan, question: "Should b publish it?" },
    "plan-3": { ...plan, repos: [], question: " " },
    "plan-4": plan,
    "plan-5": plan,
    "plan-5-review-1": { findings: [] },
  };
  Object.assign(T3, {
    runs: ({ keyPrefix }) => Effect.sync(() => runs.filter((r) => r.key.startsWith(keyPrefix))),
    start: fakeStart(({ name }, input, { key }) => {
      assert.equal(name, "review-loop");
      loop = input;
      runs.push({ id: "build", workflow: name, key, title: "Build", status: "completed", endedAt: "now" });
      const { worktree } = input;
      records.set("run-results/build", {
        disposition: "passed", outcome: "built", score: 10, summary: "",
        worktree, branch: git(worktree, "branch", "--show-current"), head: head(worktree),
      });
      return { runId: "build" };
    }),
    ask: (name, options) => {
      calls.push([name, options]);
      return Effect.succeed({ value: options.kind === "plan" ? { choice: "approve" } : { choice: "answer", reason: "Use b" } });
    },
    agent: fakeAgent((name, options) => {
      calls.push([name, options]);
      // Move the main checkout both before and after the scout that the draft adds.
      if (name === "plan-4" || name === "plan-5") commit(b, "t3.json", `{"scripts":[],"moved":"${name}"}`);
      if (name === "plan-4") {
        planned = commit(Object.fromEntries(calls)["select-1"].workspace.worktreePath, law, "Use doubles.");
        commit(platform, law, "Unrelated");
      }
      return answer(name.startsWith("scout-") ? digest(name) : answers[name]);
    }),
  });
  const input = Schema.decodeSync(epic.payload)({ project: platform, task: "build", begun, ciCycles: 7, reviews: 4, approvePlan: true });
  await epic.body(input, { id: "selected" }).run();
  return { ...paths, base, planned, calls, seen: Object.fromEntries(calls), loop };
};
let told;
const selected = () => told ??= story();

test("the architect selects the repositories to scout, asks before an incomplete plan is checked, and only a runnable plan reaches approval", async () => {
  const { calls } = await selected();
  assert.deepEqual(calls.filter(([name]) => name !== "summary").map(([name]) => name), [
    "select-1", "select-2", "scout-a", "plan-1", "owner-1", "plan-2", "owner-2", "plan-3", "plan-4", "scout-b", "plan-5", "plan-5-review-1", "owner-3",
  ]);
});

test("the owner's answer and each private report of earlier work reach only the sessions they are for", async () => {
  const { calls, seen, loop } = await selected();
  for (const [name, options] of calls) {
    const text = options.brief ?? options.data.body;
    const planner = name === "select-1" || name === "plan-5-review-1";
    assert.equal(text.split("Use b for the private guide").length, planner ? 2 : 1, name);
  }
  assert.doesNotMatch(JSON.stringify([loop, records.get("run-results/selected"), records.get("epic/selected/answers")]), /private guide/);
  for (const name of ["select-1", "plan-1", "plan-5-review-1"])
    assert.match(seen[name].brief, /private owner decision.*private A.*private B.*private C/s);
  for (const [brief, own] of [[seen["scout-a"].brief, "A"], [seen["scout-b"].brief, "B"], [loop.parent.begun, "B"]]) {
    assert.ok(brief.includes(begun.common));
    assert.deepEqual(brief.match(/private [ABC]/g), ["private " + own]);
  }
  for (const publicText of [loop.task, seen.summary.brief, seen["owner-3"].data.body]) assert.doesNotMatch(publicText, /private (owner decision|[ABC])/);
});

test("the architect keeps one thread, in which each answer and each scout's digest reaches it", async () => {
  const { seen } = await selected();
  for (const name of ["select-2", "plan-1", "plan-2", "plan-3", "plan-4", "plan-5"]) assert.equal(seen[name].thread.threadId, "select-1");
  assert.match(seen["plan-1"].brief, /7 full CI cycles and 4 reviews/);
  assert.match(seen["owner-1"].data.body, /Who owns the missing guide/);
  assert.match(seen["plan-2"].brief, /Use b/);
  assert.match(seen["owner-2"].data.body, /Should b publish it/);
  assert.match(seen["plan-4"].brief, /no repository a task/);
  assert.match(seen["plan-5"].brief, /scout-b/);
  assert.equal(seen["owner-3"].kind, "plan");
});

test("each scout and the loop work in a worktree at the commit the epic started from, whatever its main checkout does later", async () => {
  const { a, b, c, base, seen, loop } = await selected();
  for (const [name, project] of [["scout-a", a], ["scout-b", b]]) {
    const { workspace } = seen[name];
    assert.equal(seen[name].project, project);
    assert.notEqual(workspace.worktreePath, project);
    assert.equal(readFileSync(join(workspace.worktreePath, "t3.json"), "utf8"), GATE);
    assert.equal(git(workspace.worktreePath, "branch", "--show-current"), "epic/selected");
  }
  assert.equal(loop.worktree, seen["scout-b"].workspace.worktreePath);
  assert.equal(loop.base, base);
  assert.ok(!records.has("children/review-loop/selected/build/b"));
  assert.equal(head(loop.worktree), base);
  assert.notEqual(head(b), base);
  assert.equal(git(c, "branch", "--list", "epic/selected"), "");
});

test("the plan's review and a later scout read the platform at the architect's commit, and every member at its starting commit", async () => {
  const { platform, c, base, planned, seen, loop } = await selected();
  const { platform: worktree } = loop.parent.epic;
  assert.notEqual(planned, head(platform));
  assert.equal(head(worktree), planned);
  assert.ok(seen["scout-a"].brief.includes(git(platform, "rev-parse", `${planned}^`)));
  assert.ok(seen["scout-b"].brief.includes(planned));
  for (const [path, sha] of [[worktree, planned], [loop.worktree, base], [c, head(c)]])
    assert.ok(seen["plan-5-review-1"].brief.includes(`\`${path}\` at \`${sha}\``));
  // Nobody scouted c, so the loop reads that commit in its main checkout.
  assert.ok(loop.task.includes(`\`c\` (o/c): \`${c}\`, read only commit \`${head(c)}\`, not part of this epic`));
});
