// What a program does with work that isn't as planned. That is a build that ends before it works, such as without something that its machine has lost
// since the plan. It is also a commit on its own branch that nobody accepted.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { branch, cleanup, placeOf, product } from "../support/program.mjs";
import { provenTo } from "../support/repos.mjs";
import { commands, fakeStart, fakeStep, git, records } from "../support/runtime.mjs";

after(cleanup);
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { planAnswersOf } = await import("../../workflows/src/epic/schema.mjs");
const { buildOf } = await import("../../workflows/src/program/build.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");

test("a program asks the owner about a build that ended before its first session, also after a restart", async () => {
  const p = product();
  let child, asked = 0;
  T3.start = fakeStart(({ name: workflow }, input, { key }) => {
    child = { input, row: { id: "build", title: "Built", workflow, key, status: "stopped", endedAt: "now" } };
    return { runId: "build" };
  });
  // The loop runs once the program has noted its start.
  T3.runs = () => Effect.gen(function* () {
    if (!child) return [];
    if (child.input) {
      const { step } = T3;
      T3.step = fakeStep((_, __, body) => body);
      process.env.CI_BUDGET_SECONDS = "soon";
      const said = yield* Effect.catch(Effect.as(loop.body(child.input, { id: "build" }), "it passed"), ({ message }) => Effect.succeed(message));
      delete process.env.CI_BUDGET_SECONDS;
      T3.step = step;
      assert.match(said, /CI_BUDGET_SECONDS must be a positive whole number of seconds/);
      child.input = null;
      commands.runs.build = { run: { runId: "build", workflow: "review-loop", status: "stopped", endedAt: "then" }, steps: [{ name: "onEnd", kind: "step", status: "completed" }] };
    }
    return [child.row];
  });
  T3.ask = (name, { choices, data }) => Effect.sync(() => {
    asked++;
    // It has no branch that the question could name.
    assert.doesNotMatch(data.body, /milestone\/|The branch keeps the work/);
    assert.deepEqual([name, choices.map(({ value }) => value)], ["owner-merge-1", ["drop", "stop"]]);
    return { value: { choice: "stop" } };
  });
  for (let n = 1; n <= 2; n++) {
    await assert.rejects(p.play({ milestones: 1 }), /Export: stopped: .* in T3\. Not merged\. The program's work is on/);
    assert.equal(asked, n);
  }
  const { head, worktree, left } = records.get("run-results/build");
  assert.deepEqual([head, worktree, left.dirty], [null, null, 0]);
});

test("a build that goes on from another one and ends before its first session leaves what that one had built", async () => {
  const p = product();
  const { project } = p;
  git(project, "switch", "-qc", "milestone/p-m1");
  git(project, "commit", "-q", "--allow-empty", "-m", "feat: built");
  const head = git(project, "rev-parse", "HEAD");
  const settings = settingsFrom("", "settings.toml");
  T3.start = fakeStart(({ name: workflow }, input, { key }) => {
    p.runs.push({ id: "next", title: "Built", workflow, key, status: "stopped", endedAt: "now" });
    records.set("run-results/next", { disposition: "stopped", outcome: "no hooks", worktree: null, branch: null, head: null, score: null, summary: null, left: { head, branch: git(project, "branch", "--show-current"), dirty: 0 } });
    commands.runs.next = { run: { runId: "next", workflow, status: "stopped", endedAt: "then" }, steps: [{ name: "onEnd", kind: "step", status: "completed" }] };
    return { runId: "next" };
  });
  const built = { repo: "platform", path: project, worktree: project, head, issue: null, pull: null };
  const { stored } = await buildOf({ input: { project }, settings, setup: { loop: true, worktree: project, places: { platform: project }, repos: {}, left: null }, branch: "main", run: { id: "parent" }, id: "p", m: "m1", n: 1,
    issue: p.issue, ticket: p.issue, milestone: { title: "Export", task: "Export" }, prompts: { task: "{{task}}" } })("/qa2", "Repair it", { built: { runId: "first" }, stored: { branch: "milestone/p-m1", repos: [built] } }).run();
  assert.deepEqual([stored.disposition, stored.repos], ["stopped", [built]]);
});

test("an epic that goes on from another one and ends before it begins leaves the branch and the work of that one", async () => {
  const p = product();
  const { project } = p;
  git(project, "switch", "-qc", "epic/first");
  git(project, "commit", "-q", "--allow-empty", "-m", "feat: built");
  provenTo(project, "main");
  const settings = settingsFrom("", "settings.toml");
  T3.start = fakeStart(({ name: workflow }, _, { key }) => {
    p.runs.push({ id: "second", title: "Built", workflow, key, status: "stopped", endedAt: "now" });
    records.set("run-results/second", { disposition: "stopped", outcome: "no access to GitHub", branch: "epic/second", repos: [], summary: null });
    commands.runs.second = { run: { runId: "second", workflow, status: "stopped", endedAt: "then" }, steps: [{ name: "onEnd", kind: "step", status: "completed" }] };
    return { runId: "second" };
  });
  const built = { repo: "platform", path: project, worktree: project, head: git(project, "rev-parse", "HEAD"), issue: null, pull: null };
  const { stored } = await buildOf({ input: { project }, settings, setup: { loop: false, worktree: project, places: { platform: project }, repos: {}, left: null }, branch: "main", run: { id: "parent" }, id: "p", m: "m1", n: 1,
    issue: p.issue, ticket: p.issue, milestone: { title: "Export", task: "Export", heads: {} }, prompts: { task: "{{task}}" } })("/qa2", "Repair it", { built: { runId: "first" }, stored: { branch: "epic/first", repos: [built] } }).run();
  assert.deepEqual([stored.disposition, stored.branch, stored.repos], ["stopped", "epic/first", [built]]);
});

test("each epic that builds a milestone again gets what the owner told the ones before it, once, and where their loops stood", async () => {
  const p = product();
  const { project } = p;
  provenTo(project, "main");
  const settings = settingsFrom("", "settings.toml");
  const inputs = [], names = ["first", "second", "third"];
  T3.start = fakeStart(async ({ name: workflow }, input, { key }) => {
    const id = names[inputs.push(input) - 1], branch = `epic/${id}`;
    git(project, "switch", "-qc", branch);
    git(project, "commit", "-q", "--allow-empty", "-m", "feat: built");
    p.runs.push({ id, title: "Built", workflow, key, status: "completed", endedAt: "now" });
    await planAnswersOf(id).keep("plan-1", `Keep the columns of ${id}.`).run();
    records.set(`run-results/${id}`, { disposition: "passed", outcome: "built", branch, summary: "Built",
      repos: [{ repo: "platform", path: project, worktree: project, head: git(project, "rev-parse", "HEAD"), issue: null, pull: null }] });
    commands.runs[id] = { run: { runId: id, workflow, status: "completed", endedAt: "then" }, steps: [{ name: "onEnd", kind: "step", status: "completed" }] };
    return { runId: id };
  });
  const left = { common: "Before this run.", repos: { platform: "A stash" }, planAnswers: "Keep the header." };
  const build = buildOf({ input: { project }, settings, setup: { loop: false, worktree: project, places: { platform: project }, repos: {}, left }, branch: "main", run: { id: "parent" }, id: "p", m: "m1", n: 1,
    issue: p.issue, ticket: p.issue, milestone: { title: "Export", task: "Export", heads: {} }, prompts: { task: "{{task}}" } });
  const one = await build("").run();
  const two = await build("/qa1", "Repair it", one).run();
  await build("/qa2", "Repair it", two).run();
  assert.deepEqual(inputs.map(({ begun }) => begun.planAnswers.split("\n")),
    [["Keep the header."], ["Keep the header.", "Keep the columns of first."], ["Keep the header.", "Keep the columns of first.", "Keep the columns of second."]]);
  for (const { begun } of inputs) assert.deepEqual([begun.common.startsWith("Before this run."), begun.repos.platform], [true, "A stash"]);
});

test("nothing of a program's branch goes to origin beside what the run accepted: neither the commit of a person nor a refused one of the architect", async () => {
  for (const who of ["person", "architect"]) {
    const p = product();
    const write = (file) => {
      writeFileSync(join(placeOf(p), file), "text");
      git(placeOf(p), "add", file);
      git(placeOf(p), "commit", "-qm", `docs: ${file}`);
      return git(placeOf(p), "rev-parse", "HEAD");
    };
    let accepted;
    T3.agent = p.history.agent((name) => {
      if (name.includes("review")) {
        write("mine");
        return { outcome: "done", value: { findings: [] } };
      }
      if (name === "milestone-1") accepted = write("ROADMAP.md");
      if (who === "architect") write(`code-${name}.js`);
      return { outcome: "done", value: { done: false, title: "Export", task: "Export", note: "" } };
    });
    T3.ask = () => Effect.succeed({ value: { choice: "stop" } });
    const said = await p.play({ milestones: 1, approvePlan: true, planReviewers: [{}] }).then(assert.fail, ({ message }) => message);
    const origin = git(p.origin, "branch", "--list", branch) && git(p.origin, "rev-parse", branch);
    if (who === "person") assert.deepEqual([origin, /the owner ended the program/.test(said)], [accepted, true]);
    else assert.deepEqual([origin, /The workflow refused this plan/.test(said)], ["", true], said);
  }
});
