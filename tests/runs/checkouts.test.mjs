// The last word on a checkout tells the next run what the one before left there, wherever that was cut short.
import assert from "node:assert/strict";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { sandbox } from "../support/repos.mjs";
import { commands, git, records, refused } from "../support/runtime.mjs";

const { ciLogs } = await import("../../workflows/src/engine/files.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { ciOf } = await import("../../workflows/src/ci/ci.mjs");
const { forgetWord, lastWord, leftByChild, noted, takenAway, takenOver } = await import("../../workflows/src/runs/checkouts.mjs");
const { attempt } = await import("../../workflows/src/sessions/brief.mjs");
const { dir, repo, cleanup } = sandbox("checkouts");
after(cleanup);

let worktree, start, runs = 0;
beforeEach(async () => {
  records.clear();
  Object.assign(commands, { on: null, threads: {}, runs: {} });
  worktree = repo(`shop-${++runs}`, { files: { f: "baseline\n" } });
  start = await tree(worktree).run();
});
const put = (file, text = "work") => writeFileSync(join(worktree, file), text);
const now = () => tree(worktree).run();
const accept = (said) => records.set(/first run t3 workflow store set '([^']+)' true$/.exec(said)?.[1] ?? assert.fail(said), true);
const take = async (more) => takenOver("next", { worktree, branch: "main", ...more }, await lastWord(worktree).run()).run();
const said = (run) => run.then(assert.fail, ({ message }) => message);
// The next write into the store under `prefix` never happens, since somebody cancels the run right before it.
const cutBefore = (t, prefix) => {
  const { entry } = T3.store;
  t.mock.method(T3.store, "entry", (key, schema) => {
    const stored = entry(key, schema);
    return key.startsWith(prefix) ? { ...stored, set: () => Effect.fail(new Error("cancelled")) } : stored;
  });
};

test("the last word tells each file apart, and goes with the worktree", async () => {
  await noted("one", worktree, { ...start, beside: { other: start } }, "coder-1").run();
  assert.deepEqual(await lastWord(worktree).run(), { run: "one", at: start, writer: "coder-1" });
  put("draft");
  await noted("one", worktree, await now()).run();
  assert.deepEqual(await lastWord(worktree).run(), { run: "one", at: await now() });
  await forgetWord(worktree).run();
  assert.equal(await lastWord(worktree).run(), null);
});

test("a draft of a script is known to the next run, also where somebody cancels right after the first word on it", async (t) => {
  let writes = 0;
  const { entry } = T3.store;
  t.mock.method(T3.store, "entry", (key, schema) => {
    const stored = entry(key, schema);
    return key.startsWith("scripts/") ? { ...stored, set: (value) => ++writes > 1 ? Effect.fail(new Error("cancelled")) : stored.set(value) } : stored;
  });
  await assert.rejects(ciOf(1, { logs: ciLogs("one"), setup: { worktree, branch: "main" }, budgets: { ci: 30 }, run: "one", at: start, ci: "echo work > draft" }).run(), /cancelled/);
  assert.deepEqual(await lastWord(worktree).run(), { run: "one", at: await now() });
  assert.equal((await now()).dirty, 1);
});

test("a draft of a session is known to the next run, also where somebody cancels right after the first word on it", async (t) => {
  cutBefore(t, "left/");
  T3.agent = { try: () => Effect.sync(() => (put("draft"), { outcome: "done", thread: { threadId: "coder" }, value: "done" })) };
  await assert.rejects(attempt("one", "coder-1", { client: "claude", preset: "coder", project: worktree, checkout: { worktree, branch: "main", at: start }, brief: "Work" }).run(), /cancelled/);
  assert.deepEqual(await lastWord(worktree).run(), { run: "one", at: await now() });
  assert.equal((await now()).dirty, 1);
});

test("what a run saw of the checkout after the one it started counts for the next one", async () => {
  // The child stopped before it could look at its own draft.
  commands.runs.child = { run: { runId: "child", workflow: "review-loop", status: "cancelled", endedAt: "then" }, steps: [{ name: "coder-1", kind: "agent", status: "cancelled", threadId: "writer" }] };
  commands.threads.writer = { threadId: "writer", status: "interrupted", activeRunId: null, updatedAt: new Date().toISOString() };
  await noted("child", worktree, start, "coder-1").run();
  put("draft");
  assert.equal((await leftByChild("epic", "child", { worktree, branch: "main" }, start).run()).dirty, 1);
  renameSync(join(worktree, "draft"), join(dir, "draft"));
  assert.match(await said(take()), /Put the files of the run back, then run t3 workflow resume next/);
  renameSync(join(dir, "draft"), join(worktree, "draft"));
  assert.equal((await take()).dirty, 1);
});

test("the word of an unrelated run is none for a child that never began, and the checkout counts as its parent lent it", async () => {
  put("other");
  await noted("stranger", worktree, await now()).run();
  rmSync(join(worktree, "other"));
  assert.deepEqual(await leftByChild("epic", "child", { worktree, branch: "main" }, start).run(), start);
  await noted("stranger", worktree, { ...start, dirty: 1, work: ["w"] }).run();
  git(worktree, "commit", "-q", "--allow-empty", "-m", "docs: mine");
  assert.match(await said(leftByChild("epic", "child", { worktree, branch: "main" }, start).run()), /Expected a clean main in \S+ at \w+, found main/);
});

test("a run that needs another branch than the last session left asks for the switch, and goes on from the head that the person chose", async () => {
  git(worktree, "switch", "-qc", "side");
  git(worktree, "commit", "-q", "--allow-empty", "-m", "feat: aside");
  put("draft");
  await noted("one", worktree, await now()).run();
  assert.match(await said(take({ base: start.head })), /^The last session in \S+ left it on side instead of main\. Switch back to main, and merge side there if its commits belong to the work, then run t3 workflow resume next$/);
  git(worktree, "switch", "-q", "main");
  renameSync(join(worktree, "draft"), join(dir, "draft"));
  assert.match(await said(take({ base: start.head })), /Put the files of the run back/);
  renameSync(join(dir, "draft"), join(worktree, "draft"));
  assert.deepEqual([(await take({ base: start.head })).head, (await now()).dirty], [start.head, 1]);
  // Any other branch is of somebody else.
  await noted("one", worktree, { ...(await now()), branch: "side" }).run();
  git(worktree, "switch", "-qc", "personal");
  assert.match(await said(take()), /found personal at \w+ .*Move your work away and switch back to main/);
});

test("a session that stopped in a rebase leaves it to a person to end that", async () => {
  await noted("one", worktree, { ...start, branch: "(detached)" }).run();
  git(worktree, "switch", "-q", "--detach");
  assert.match(await said(take()), /left it on \(detached\) instead of main\. Switch back to main, then run/);
});

test("a recovery misses each file that somebody took out after the last word, and none that is committed or that the session took out itself", async () => {
  put("draft");
  put("f", "edited\n");
  await noted("one", worktree, await now()).run();
  const gone = async () => (await takenAway(worktree, await now()).run())?.paths ?? null;
  assert.equal(await gone(), null);
  git(worktree, "restore", "f");
  assert.deepEqual(await gone(), ["f"]);
  put("f", "edited\n");
  git(worktree, "commit", "-qam", "feat: edit");
  assert.equal(await gone(), null);
  rmSync(join(worktree, "draft"));
  assert.deepEqual(await gone(), ["draft"]);
  // A session had the checkout since then. What it took out until its end is its own work.
  commands.runs.one = { run: { runId: "one", workflow: "review-loop", status: "cancelled", endedAt: "then" }, steps: [{ name: "coder-2", kind: "agent", status: "cancelled", threadId: "writer" }] };
  commands.threads.writer = { threadId: "writer", status: "interrupted", activeRunId: null, updatedAt: new Date().toISOString() };
  const { at } = await lastWord(worktree).run();
  await noted("one", worktree, at, "coder-2").run();
  assert.equal(await gone(), null);
  commands.threads.writer.updatedAt = new Date(Date.now() - 60_000).toISOString();
  assert.deepEqual(await gone(), ["draft"]);
  commands.threads.writer = () => refused("no such thread");
  assert.deepEqual(await gone(), ["draft"], "nobody can tell when it ended");
});

test("a recovery misses staged work that somebody only took out of the index", async () => {
  put("f", "staged\n");
  git(worktree, "add", "f");
  put("f", "baseline\n");
  const at = await now();
  assert.match(at.work[0], / MM f$/);
  commands.runs.one = { run: { runId: "one", workflow: "review-loop", status: "cancelled", endedAt: "then" }, steps: [{ name: "coder-2", kind: "agent", status: "cancelled", threadId: "writer" }] };
  await setTimeout(20); // the clock of a file system ticks every few milliseconds
  commands.threads.writer = { threadId: "writer", status: "interrupted", activeRunId: null, updatedAt: new Date(Date.now() - 5000).toISOString() };
  await setTimeout(20);
  await noted("one", worktree, at, "coder-2").run();
  git(worktree, "reset", "-q", "f");
  assert.equal((await now()).dirty, 0);
  const found = await takenAway(worktree, await now()).run();
  assert.deepEqual(found.paths, ["f"]);
  accept(await said(take()));
  assert.equal((await take()).dirty, 0);
});
