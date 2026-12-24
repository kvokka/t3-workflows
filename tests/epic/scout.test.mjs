// Selection and expansion through the epic body, with temporary repositories and T3 stand-ins.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeAgent, fakeStart, git, records, replay } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { dir: tmp, repo, cleanup } = sandbox("scout");
after(cleanup);
const owner = join(tmp, "o");
const root = join(owner, "root");
const a = join(owner, "a");
const b = join(owner, "b");
const c = join(owner, "c");
const ci = '{"scripts":[{"name":"ci","command":"true"}]}';
const commit = (cwd) => {
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", "change");
  return git(cwd, "rev-parse", "HEAD");
};
const calls = [];
const topic = "engineering/system/rules/test.md";
const plan = { title: "build", root: "", criteria: ["1. Built"], seams: [], repos: [{ repo: "b", task: "build", done: "built", rules: ["test"] }] };
const runs = [];
let loop;
Object.assign(T3, {
  runs: ({ keyPrefix }) => Effect.sync(() => runs.filter((r) => r.key.startsWith(keyPrefix))),
  start: fakeStart(({ name }, input, { key }) => {
    assert.equal(name, "review-loop");
    loop = input;
    runs.push({ id: "build", workflow: name, key, title: "Build", status: "completed", endedAt: "now" });
    const { worktree, epic } = input;
    records.set("run-results/build", {
      disposition: "passed", outcome: "built", score: 10, summary: "",
      worktree, branch: git(worktree, "branch", "--show-current"), head: git(worktree, "rev-parse", "HEAD"), rootHead: epic.rootHead,
    });
    return { runId: "build" };
  }),
  ask: (name, options) => {
    calls.push([name, options]);
    return Effect.succeed({ value: options.kind === "plan" ? { choice: "approve" } : { choice: "answer", reason: "Use b" } });
  },
  stop: (reason) => Effect.fail(new Error(reason)),
  agent: fakeAgent((name, options) => {
    calls.push([name, options]);
    if (name === "plan-4" || name === "plan-5") {
      // Move the main checkout both before and after the scout added by the draft.
      writeFileSync(join(b, "t3.json"), "{}");
      writeFileSync(join(b, "extra"), name);
      commit(b);
    }
    if (name === "plan-4") {
      const tree = Object.fromEntries(calls)["select-1"].workspace.worktreePath;
      writeFileSync(join(tree, topic), "When: testing\nUse doubles.");
      commit(tree);
      writeFileSync(join(root, topic), "When: unrelated");
      commit(root);
    }
    const value = name === "select-1" ? { repos: ["unknown"] }
      : name === "select-2" ? { repos: ["a"] }
      : name.startsWith("scout-") ? { involved: true, digest: name }
      : name === "plan-1" ? { ...plan, repos: [], question: "Who owns the missing guide?" }
      : name === "plan-2" ? { ...plan, question: "Should b publish it?" }
      : name === "plan-3" ? { ...plan, repos: [], question: " " }
      : name === "plan-5-review-1" ? { findings: [] }
      : name.startsWith("plan-") ? plan : null;
    return value ? { outcome: "done", value } : { outcome: "failed", reason: "no session" };
  }),
});
process.env.HOME = process.env.TMPDIR = tmp;
process.env.PATH = tmp + ":" + process.env.PATH;
const { default: epic } = await import("../../workflows/epic.mjs");
const repos = { root: { path: "." } };
for (const name of ["a", "b", "c", "d", "e", "f"]) repos[name] = { path: `../${name}`, about: name };
repos.d.sharedChecks = ["engineering/system/rules"];
for (const name of Object.keys(repos))
  repo(name, { files: { "t3.json": name === "b" ? "{}" : ci, ...(name === "root" && { "epic.json": JSON.stringify({ repos }) }) } });
let base, recovered, begun, seen; // what the scenarios below leave to the ones after them

test("a gate repaired only in the working files does not pass for the committed project, before any session", async () => {
  writeFileSync(join(b, "t3.json"), ci);
  await assert.rejects(epic.body({ root, task: "build" }, { id: "nocheck" }).run(), /b at .*t3.json has no script named ci/);
  assert.deepEqual(calls, []);
  assert.equal(git(root, "branch", "--list", "epic/nocheck"), "");
  base = commit(b);
});

test("a rule topic without its When stops the epic before any session", async () => {
  const folder = join(root, "engineering", "system", "rules");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "test.md"), "When:   ");
  commit(root);
  await assert.rejects(epic.body({ root, task: "build" }, { id: "invalid" }).run(), /When:/);
  assert.deepEqual(calls, []);
  assert.equal(git(root, "branch", "--list", "epic/invalid"), "");
  await epic.onEnd({}, { id: "invalid", outcome: "stopped" }).run();
  writeFileSync(join(folder, "test.md"), "When: testing");
  commit(root);
});

test("a stop at the next question leaves no commits, stashes or loops to recover, only the answers given", async () => {
  const { begunBy } = await import("../../workflows/src/commands/resume.mjs");
  const { step, ask } = T3;
  const stopped = "deadbeef0001";
  const retry = replay();
  T3.ask = (name) => Effect.succeed({ value: name === "owner-1"
    ? { choice: "answer", reason: "Use b for the private guide" } : { choice: "stop" } });
  const interrupted = () => retry.run(epic.body({ root, task: "build" }, { id: stopped }));
  try {
    await assert.rejects(interrupted(), /owner ended the run at the plan/);
    // Replay the write itself as if its reply had been lost.
    assert.ok(retry.journal.delete("keep-answer-1"));
    await assert.rejects(interrupted(), /owner ended the run at the plan/);
  } finally {
    Object.assign(T3, { step, ask });
  }
  await epic.onEnd({}, { id: stopped, outcome: "stopped" }).run();
  assert.deepEqual(runs, []);
  recovered = await begunBy(root, [stopped], "resume").run();
  assert.ok(recovered);
  assert.match(recovered.planAnswers, /Who owns the missing guide\?.*Use b for the private guide/s);
  assert.equal(records.get(`epic/${stopped}/answers`), recovered.planAnswers);
});

test("an epic begun from that stop asks before it validates an incomplete plan or scouts more, and only a runnable plan reaches approval", async () => {
  calls.length = 0;
  writeFileSync(join(a, "t3.json"), "{}");
  begun = { ...recovered, common: "private owner decision", repos: { a: "private A", b: "private B", c: "private C" } };
  const input = Schema.decodeSync(epic.payload)({ root, task: "build", begun, ciCycles: 7, reviews: 4, approvePlan: true });
  await epic.body(input, { id: "selected" }).run();
  assert.deepEqual(calls.filter(([name]) => name !== "summary").map(([name]) => name), [
    "select-1", "select-2", "scout-a", "plan-1", "owner-1", "plan-2", "owner-2", "plan-3", "plan-4", "scout-b", "plan-5", "plan-5-review-1", "owner-3",
  ]);
  seen = Object.fromEntries(calls);
});

test("in that epic the owner's answer and each private report reach only the sessions they are for", () => {
  for (const [name, options] of calls) {
    const text = options.brief ?? options.data.body;
    const planner = name === "select-1" || name === "plan-5-review-1";
    assert.equal(text.split("Use b for the private guide").length, planner ? 2 : 1, name);
  }
  assert.doesNotMatch(JSON.stringify([loop, records.get("run-results/selected"), records.get("epic/selected/answers")]), /private guide/);
  for (const name of ["select-1", "plan-1", "plan-5-review-1"])
    assert.match(seen[name].brief, /private owner decision.*private A.*private B.*private C/s);
  for (const [brief, own] of [[seen["scout-a"].brief, "A"], [seen["scout-b"].brief, "B"], [loop.begun, "B"]]) {
    assert.ok(brief.includes(begun.common));
    assert.deepEqual(brief.match(/private [ABC]/g), ["private " + own]);
  }
  for (const publicText of [loop.task, seen.summary.brief, seen["owner-3"].data.body]) assert.doesNotMatch(publicText, /private (owner decision|[ABC])/);
});

test("in that epic the architect keeps one thread, and each scout and the loop work in a worktree at the committed base", () => {
  for (const name of ["select-2", "plan-1", "plan-2", "plan-3", "plan-4", "plan-5"]) assert.equal(seen[name].thread.threadId, "select-1");
  assert.match(seen["plan-1"].brief, /7 full CI cycles and 4 reviews/);
  assert.match(seen["owner-1"].data.body, /Who owns the missing guide/);
  assert.match(seen["plan-2"].brief, /Use b/);
  assert.match(seen["owner-2"].data.body, /Should b publish it/);
  assert.match(seen["plan-4"].brief, /no repository a task/);
  assert.match(seen["plan-5"].brief, /scout-b/);
  assert.equal(seen["owner-3"].kind, "plan");
  for (const [name, project] of [["scout-a", a], ["scout-b", b]]) {
    const { workspace } = seen[name];
    assert.equal(seen[name].project, project);
    assert.notEqual(workspace.worktreePath, project);
    assert.equal(readFileSync(join(workspace.worktreePath, "t3.json"), "utf8"), ci);
    assert.equal(git(workspace.worktreePath, "branch", "--show-current"), "epic/selected");
  }
  assert.equal(loop.worktree, seen["scout-b"].workspace.worktreePath);
  assert.equal(loop.base, base);
  assert.ok(!records.has("children/review-loop/selected/build/b"));
  assert.equal(git(loop.worktree, "rev-parse", "HEAD"), base);
  assert.notEqual(git(b, "rev-parse", "HEAD"), base);
  assert.equal(git(c, "branch", "--list", "epic/selected"), "");
});

test("in that epic a repository whose CI uses what the architect changed gets the new root, and the review names each checkout at its commit", () => {
  const review = seen["plan-5-review-1"].brief;
  const { rulesRoot, rootHead, rules } = loop.epic;
  // No scout selected d, but its CI consumes a directory changed by the architect.
  const consumer = records.get("run-results/selected").repos.find((r) => r.repo === "d");
  assert.equal(consumer.rootHead, rootHead);
  assert.notEqual(consumer.worktree, join(owner, "d"));
  assert.notEqual(rootHead, git(root, "rev-parse", "HEAD"));
  assert.ok(seen["scout-a"].brief.includes(git(root, "rev-parse", rootHead + "^")));
  assert.ok(seen["scout-b"].brief.includes(rootHead));
  for (const [path, sha] of [[rulesRoot, rootHead], [loop.worktree, base], [c, git(c, "rev-parse", "HEAD")]])
    assert.ok(review.includes(`\`${path}\` at \`${sha}\``));
  assert.ok(review.includes(topic) && !review.includes("unrelated"));
});

test("the part of that loop's brief that is copied to a native agent stands on its own, without the coder's history", async () => {
  const { rulesRoot, rootHead, rules } = loop.epic;
  const { epicOf, epicPrompts } = await import("../../workflows/src/loop/epic.mjs");
  const { readPrompts } = await import("../../workflows/src/sessions/prompts.mjs");
  const prompts = await readPrompts("review-loop", epicPrompts).run();
  const brief = epicOf({ prompts, epic: loop.epic, rows: [], gaps: [], rules });
  const [, source] = /writer and helper, .*applicable topics.*file paths.*\n([^\n]+)/.exec(brief);
  const [, path, sha] = /`([^`]+)` at `([^`]+)`/.exec(source);
  assert.equal(path, rulesRoot);
  assert.equal(sha, rootHead);
  assert.equal(git(path, "show", `${sha}:${topic}`), "When: testing\nUse doubles.");
  assert.ok(brief.includes(topic) && brief.includes("Use doubles."));
});
