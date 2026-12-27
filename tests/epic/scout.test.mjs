// The planning of an epic over many repositories: the architect selects those to scout, asks the owner and plans again,
// and an epic goes on from the answers of the one before it.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { GATE, mapOf, sandbox } from "../support/repos.mjs";
import { commands, fakeAgent, fakeStart, git, records, refused, replay } from "../support/runtime.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const { default: epic } = await import("../../workflows/epic.mjs");
const { begunBy } = await import("../../workflows/src/commands/resume.mjs");
const { step } = T3;
beforeEach(() => { // replay() puts its own in place
  T3.step = step;
  commands.on = null;
});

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
  // So does a limit that no CI can have.
  commit(b, "t3.json", GATE);
  commit(b, "mise.toml", "[env]\nCI_BUDGET_SECONDS = 0\n");
  await assert.rejects(epic.body({ project: platform, task: "build" }, { id: "nocheck" }).run(), /b at .*CI_BUDGET_SECONDS must be a positive whole number/);
});

test("laws that a member's sessions cannot get end the epic before its first session, however many repositories it has", async () => {
  for (const members of [["a", "b", "c", "d"], ["a", "b", "c", "d", "e"]]) {
    const paths = product(...members);
    const last = members.at(-1);
    // A member that names the platform gets the revisions the epic works with.
    const base = commit(paths[last], ".engineering-principles.toml", 'platform = "o/platform"\nplatformPath = "../platform"\n');
    const asked = [];
    const id = `lawless${members.length}`;
    commands.on = (file, args) => {
      if (file === "claude") return [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }];
      if (file !== "python3") return;
      const [, , , folder, , preset, , refs] = args;
      const repo = git(folder, "remote", "get-url", "origin").split("/").at(-1).replace(".git", "");
      asked.push([repo, preset]);
      if (repo === last) assert.deepEqual([head(folder), /^platform = "(.*)"$/m.exec(readFileSync(refs, "utf8"))[1]], [base, `epic/${id}`]);
      return repo === last && preset === "utility" ? refused("unknown key platfrom") : { interfaceVersion: 1, split: [] };
    };
    T3.agent = fakeAgent((name) => assert.fail(`unexpected session ${name}`));
    await assert.rejects(epic.body({ project: paths.platform, task: "build" }, { id }).run(),
      ({ message }) => message.includes("refuses a session with the preset utility in ") && message.includes(`/${last}`) && message.endsWith(": unknown key platfrom"));
    // A read that failed is repeated once.
    assert.deepEqual(asked, ["platform", ...members, last].flatMap((name) => ["coder", "utility"].map((preset) => [name, preset])));
    // Before the architect's selection a member has no worktree, and the passing copy is gone.
    if (members.length > 4) assert.equal(git(paths[last], "worktree", "list").split("\n").length, 1);
  }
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
  assert.equal(records.get(`epic/${id}/answers`).length, 1);
  assert.deepEqual(begun.repos, {});
});

test("what the owner says to go on after a failed session of the architect reaches the next epic, also without another answer", async () => {
  const { platform } = product("b");
  const id = "deadbeef0002";
  const { agent, run } = replay();
  T3.agent = agent((name) => name.startsWith("scout-") ? answer(digest(name)) : name === "plan-1" ? { outcome: "failed", reason: "the agent could not be started: no seat" }
    : answer({ ...plan, repos: [], question: "Who owns the missing guide?" }));
  T3.ask = (name) => Effect.succeed({ value: name === "plan-1/stuck-1" ? { choice: "again", reason: "Use b for the guide." } : { choice: "stop" } });
  T3.runs = () => Effect.succeed([]);
  await assert.rejects(run(epic.body({ project: platform, task: "build" }, { id })), /owner ended the run at the plan/);
  await epic.onEnd({}, { id, outcome: "stopped" }).run();
  assert.match((await begunBy(platform, [id], "resume").run()).planAnswers, /after a session gave no result: Use b for the guide\./);
});

test("the reason of a stop at the architect's question reaches the next epic, with a new task as well", async () => {
  const { platform } = product("b");
  const id = "deadbeef0003";
  const { agent, run } = replay();
  T3.agent = agent((name) => name.startsWith("scout-") ? answer(digest(name)) : answer({ ...plan, repos: [], question: "Which format?" }));
  T3.ask = () => Effect.succeed({ value: { choice: "stop", reason: "Keep CSV and remove JSON." } });
  T3.runs = () => Effect.succeed([]);
  await assert.rejects(run(epic.body({ project: platform, task: "build" }, { id })), /owner ended the run at the plan/);
  await epic.onEnd({}, { id, outcome: "stopped" }).run();
  assert.match((await begunBy(platform, [id], "resume").run()).planAnswers, /Asked about Which format\?[^]*The owner ended the epic: Keep CSV and remove JSON\./);
});

test("what the owner says beside the approval of a plan reaches the next epic", async () => {
  const { platform } = product("b");
  const id = "deadbeef0004";
  const { agent, run } = replay();
  T3.agent = agent((name) => answer(name.startsWith("scout-") ? digest(name) : plan));
  T3.ask = () => Effect.succeed({ value: { choice: "approve", reason: "Keep CSV because our partners need it." } });
  T3.runs = () => Effect.succeed([]);
  T3.start = () => Effect.fail(new Error("cut"));
  await assert.rejects(run(epic.body({ project: platform, task: "build", approvePlan: true, planReviewers: [] }, { id })), /cut/);
  await epic.onEnd({}, { id, outcome: "failed" }).run();
  assert.match((await begunBy(platform, [id], "resume").run()).planAnswers, /The owner approved the plan: Keep CSV because our partners need it\./);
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
      if (options.runtimeMode) {
        const { workspace: { worktreePath: copy } } = options; // gone with the session
        options.copy = { head: head(copy), branch: git(copy, "branch", "--show-current"), gate: readFileSync(join(copy, "t3.json"), "utf8") };
      }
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

test("each scout reads a copy of the commit the epic started from, and the loop works in a worktree there, whatever its main checkout does later", async () => {
  const { a, b, c, base, seen, loop } = await selected();
  for (const [name, project] of [["scout-a", a], ["scout-b", b]]) {
    assert.equal(seen[name].project, project);
    assert.deepEqual(seen[name].copy, { head: name === "scout-b" ? base : head(a), branch: "", gate: GATE });
  }
  assert.equal(git(loop.worktree, "branch", "--show-current"), "epic/selected");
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
