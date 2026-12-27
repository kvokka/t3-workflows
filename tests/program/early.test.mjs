// A build of a milestone that ends before it works, such as without something that its machine has lost since the plan. The program goes on to the owner.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { cleanup, product } from "../support/program.mjs";
import { commands, fakeStart, fakeStep, git, records } from "../support/runtime.mjs";

after(cleanup);
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { buildOf } = await import("../../workflows/src/program/build.mjs");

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
  T3.ask = (name, { choices }) => Effect.sync(() => {
    asked++;
    assert.deepEqual([name, choices.map(({ value }) => value)], ["owner-merge-1", ["drop", "stop"]]);
    return { value: { choice: "stop" } };
  });
  for (let n = 1; n <= 2; n++) {
    await assert.rejects(p.play({ milestones: 1 }), /Export: stopped: .*Not merged, its work is on milestone\/abcd1234-m1/);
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
  const settings = (await import("../../workflows/src/settings/file.mjs")).settingsFrom("", "settings.toml");
  T3.start = fakeStart(({ name: workflow }, input, { key }) => {
    p.runs.push({ id: "next", title: "Built", workflow, key, status: "stopped", endedAt: "now" });
    records.set("run-results/next", { disposition: "stopped", outcome: "no hooks", worktree: null, branch: null, head: null, score: null, summary: null, left: { head, branch: git(project, "branch", "--show-current"), dirty: 0 } });
    commands.runs.next = { run: { runId: "next", workflow, status: "stopped", endedAt: "then" }, steps: [{ name: "onEnd", kind: "step", status: "completed" }] };
    return { runId: "next" };
  });
  const built = { repo: "platform", path: project, worktree: project, head, issue: null, pull: null };
  const { stored } = await buildOf({ input: { project }, settings, setup: { loop: true, worktree: project, places: { platform: project }, repos: {}, left: null }, branch: "main", run: { id: "parent" }, id: "p", m: "m1", n: 1,
    issue: p.issue, ticket: p.issue, milestone: { title: "Export", task: "Export" }, prompts: { task: "{{task}}" } })("/qa2", "Repair it", { built: { runId: "first" }, stored: { repos: [built] } }).run();
  assert.deepEqual([stored.disposition, stored.repos], ["stopped", [built]]);
});
