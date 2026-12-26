// What a loop of an epic takes over from one that was cut short: its unfinished work, and nothing that came later.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { wordKey } from "../support/records.mjs";
import { CRASH, sandbox } from "../support/repos.mjs";
import { commands, git, records, refused } from "../support/runtime.mjs";

const { ciLogs } = await import("../../workflows/src/engine/files.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { checksOf, ciOf } = await import("../../workflows/src/ci/ci.mjs");
const { inherit } = await import("../../workflows/src/loop/continue.mjs");
const { placeOf } = await import("../../workflows/src/loop/setup.mjs");
const { repo, cleanup } = sandbox("loop-continue");
after(cleanup);

let worktree, at, tries, runs = 0;
beforeEach(async () => {
  records.clear();
  commands.threads = {};
  worktree = repo(`shop-${++runs}`, { files: { fixture: "baseline" } });
  at = await tree(worktree).run();
  tries = 0;
  rmSync(ciLogs("cut"), { recursive: true, force: true });
});
const write = (file, text) => writeFileSync(join(worktree, file), text);
// Somebody cancelled the run `cut` in the last of these `steps`. It knew the worktree as `kept` before it gave that to the session or script
// `writer`. Its clean-up gave up, so each run that goes on for it cleans up first.
let word;
const cancelled = (steps, kept = at, writer = steps.at(-1)?.name) => {
  records.set("review-loop/runs/cut", { task: "Paint", base: at.head, branch: "main", worktree, common: join(worktree, ".git"), history: [], gaps: [],
    evidence: [], feedback: "", answers: [], round: 1 });
  word = { run: "cut", ...(kept && { at: kept }), ...(writer && { writer }) };
  commands.runs.cut = { run: { runId: "cut", workflow: "review-loop", status: "cancelled", endedAt: "then" },
    steps: [{ name: "keep-coder-1", kind: "step", status: "completed" }, ...steps, { name: "onEnd", kind: "step", status: "failed", attempts: 4 }] };
  records.set("cancellation/cut", "draining");
};
const goOn = async () => {
  records.set(wordKey(worktree), word);
  for (const key of [...records.keys()]) if (key.startsWith("worktrees/")) records.delete(key);
  return (await placeOf({ project: worktree, continue: "cut", parent: { branch: "main", epic: {} } }, await inherit("cut").run(), `next-${++tries}`).run()).at;
};
const accept = (said) => records.set(/first run t3 workflow store set '(accepted\/after-cut\/\w+)' true$/.exec(said)?.[1] ?? assert.fail(said), true);
// The log of Git has whole seconds, so right after the end it can leave open where HEAD stood.
const MOVED = /^(?:Error: )?The run cut was cut short at \S+, and (?:HEAD in \S+ stood at \w+ then, and at \w+ since|Git does not show where HEAD in \S+ stood then)\./;
const script = { status: "cancelled", kind: "step", threadId: null };

test("a loop that was cancelled before its script or its session began leaves the worktree as it last knew it", async () => {
  for (const step of [{ ...script, name: "ci-1" }, { ...script, name: "check-1-2" }, { name: "coder-2", kind: "agent", status: "cancelled", threadId: null }]) {
    cancelled([step]);
    write("personal", "mine");
    await assert.rejects(goOn(), /Expected a clean main in \S+ at \w+, found main at \w+ with 1 uncommitted paths/, step.name);
    rmSync(join(worktree, "personal"));
    assert.deepEqual(await goOn(), at);
  }
});

test("uncommitted work of a coder that is gone after its cancelled script waits for a person", async () => {
  write("draft", "work");
  const kept = await tree(worktree).run();
  await ciOf(1, { logs: ciLogs("cut"), setup: { worktree, branch: "main" }, budgets: { ci: 30 }, run: "cut", at: kept, ci: "true" }).run();
  cancelled([{ ...script, name: "ci-1" }], kept);
  rmSync(join(worktree, "draft"));
  for (const file of readdirSync(ciLogs("cut"), { recursive: true }).filter((name) => name.endsWith(".ended")).concat("none")) {
    const said = await goOn().then(assert.fail, ({ message }) => message);
    assert.match(said, /a part of the work that the run had left uncommitted in \S+ before is gone or changed/);
    if (file !== "none") rmSync(join(ciLogs("cut"), file)); // and now where nobody can tell the end of the script
    else accept(said);
  }
  assert.equal((await goOn()).dirty, 0);
});

test("what a cancelled script left goes on with the next loop, and what a person changed after its end stops that one", async () => {
  const step = { logs: ciLogs("cut"), setup: { worktree, branch: "main" }, budgets: { ci: 30 }, run: "cut", at };
  for (const [name, run] of [["ci-1", (ci) => ciOf(1, { ...step, ci }).run()], ["check-1-1", (command) => checksOf(1, [{ command, why: "try" }], step).run()]]) {
    rmSync(step.logs, { recursive: true, force: true });
    await run("printf generated > fixture");
    cancelled([{ ...script, name }]);
    assert.equal((await goOn()).dirty, 1, name);
    await setTimeout(20); // the clock of a file system ticks every few milliseconds
    write("fixture", "mine");
    await assert.rejects(goOn(), /^Error: The run cut was cut short at \S+, and fixture in \S+ is newer\. Move your work away, then run t3 workflow resume next/, name);
    git(worktree, "commit", "-qam", "docs: mine");
    await assert.rejects(goOn(), MOVED, name);
    git(worktree, "reset", "-q", "--hard", at.head);
    assert.deepEqual(await goOn(), at, name);
  }
  // The shells went down with the script.
  rmSync(step.logs, { recursive: true });
  await assert.rejects(ciOf(1, { ...step, ci: `printf generated > fixture; ${CRASH}` }).run(), /was cut short/);
  cancelled([{ ...script, name: "ci-1" }]);
  accept(await goOn().then(assert.fail, ({ message }) => {
    assert.match(message, /^The run cut was cut short, and nobody can tell its work in \S+ from that of somebody else\./);
    return message;
  }));
  assert.equal((await goOn()).dirty, 1);
  write("fixture", "mine");
  await assert.rejects(goOn(), /nobody can tell/);
});

test("the commit and the files of a cancelled coder go on with the next loop, also where the loop before never knew the worktree, and later ones stop that", async () => {
  for (const kept of [at, null]) {
    records.clear();
    git(worktree, "reset", "-q", "--hard", at.head);
    git(worktree, "commit", "--allow-empty", "-qm", "feat: work");
    write("open", "of the coder");
    const left = await tree(worktree).run();
    commands.threads.writer = { threadId: "writer", status: "interrupted", activeRunId: null, updatedAt: new Date(Date.now() - 4999).toISOString() };
    cancelled([{ name: "coder-2", kind: "agent", status: "cancelled", threadId: "writer" }], kept);
    assert.deepEqual(await goOn(), left);
    await setTimeout(20);
    write("personal", "mine");
    await assert.rejects(goOn(), /personal in \S+ is newer/);
    rmSync(join(worktree, "personal"));
    git(worktree, "commit", "--allow-empty", "-qm", "docs: mine");
    const said = await goOn().then(assert.fail, ({ message }) => message);
    assert.match(said, MOVED);
    accept(said);
    assert.notEqual((await goOn()).head, left.head);
    rmSync(join(worktree, "open"));
  }
});

test("a loop goes on also once somebody deleted the thread of a coder that the run had seen stop, and alone it asks for no thread", async () => {
  git(worktree, "commit", "--allow-empty", "-qm", "feat: work");
  commands.threads.writer = () => refused("no such thread");
  const coder = { name: "coder-1", kind: "agent", status: "completed", threadId: "writer", endedAt: new Date().toISOString() };
  // A look gives the last word of the thread. A step that only proves the stop has its own end, and so has the clean-up.
  for (const seen of [{ name: "coder-1/idle", result: coder.endedAt }, { name: "coder-1/unfinished", result: `"${coder.endedAt}"` }, { name: "coder-1/attempt-1/stopped", result: null }, null]) {
    cancelled([coder, ...(seen ? [{ ...script, ...seen, status: "completed", endedAt: new Date().toISOString() }] : [])], at, coder.name);
    if (!seen) {
      Object.assign(commands.runs.cut.steps.at(-1), { status: "completed", endedAt: new Date().toISOString() });
      records.set("cancellation/cut", "idle");
    }
    assert.equal((await goOn()).head, git(worktree, "rev-parse", "HEAD"), seen?.name);
  }
  cancelled([coder]);
  await assert.rejects(goOn(), /Agent stop unconfirmed/);
});

test("a loop goes on also once somebody deleted the threads of failed sessions that the run had seen stop, whichever look saw it", async () => {
  commands.threads.first = commands.threads.second = () => refused("no such thread");
  const failed = [["coder-1", "first"], ["coder-1-again", "second"], ["coder-1-again-2", "second"]];
  const steps = failed.map(([name, threadId]) => ({ name, kind: "agent", status: "failed", threadId }));
  for (const proofs of [["coder-1/attempt-1/stopped", "coder-1/attempt-2/stopped", "coder-1/attempt-3/stopped"], ["coder-1/left", "coder-1-again/ended", "coder-1-again-2/stopped"]]) {
    cancelled([...steps, ...proofs.map((name) => ({ ...script, name, status: "completed" }))], at, null);
    assert.deepEqual(await goOn(), at);
    for (const missing of proofs) {
      cancelled([...steps, ...proofs.filter((name) => name !== missing).map((name) => ({ ...script, name, status: "completed" }))], at, null);
      await assert.rejects(goOn(), /Agent stop unconfirmed/, missing);
    }
  }
});

test("a thread that is still at work after the loop was cancelled keeps the next one from the worktree", async () => {
  commands.threads.writer = { threadId: "writer", status: "running", activeRunId: "turn" };
  cancelled([{ name: "coder-2", kind: "agent", status: "failed", threadId: "writer" }]);
  await assert.rejects(goOn(), /Agent stop unconfirmed/);
});

test("a loop of an epic that has to ask about what the cancelled one left pauses at its setup, with no result", async (t) => {
  const { keepSettings } = await import("../support/records.mjs");
  const { replay } = await import("../support/runtime.mjs");
  const { step, stop } = T3;
  t.after(() => { Object.assign(T3, {step,stop}); });
  T3.stop = reason => Effect.fail(new Error(reason));
  const {default: loop} = await import("../../workflows/review-loop.mjs");
  const h = replay();
  keepSettings("epic");
  cancelled([], null);
  write("notes","mine");
  records.set("worktrees" + worktree, ["epic"]);
  records.set(wordKey(worktree), word);
  records.set("children/review-loop/job", {parent:"epic", id:"child", workflow:"review-loop", key:"job"});
  commands.runs.epic = {run:{endedAt:null,status:"waiting"},steps:[]};
  const parent = {run:"epic", key:"job", tag:"m1", branch:"main", epic:{id:"e",repo:"platform",working:["platform"],platform:worktree,gaps:[]}};
  const play = () => h.run(loop.body({project:worktree, parent, continue:"cut"}, {id:"child"}));
  await assert.rejects(play(),/was cut short.*store set/);
  assert.deepEqual([h.journal.has("setup"),records.has("run-results/child")], [false,false]);
});

test("a loop that goes on hears why the one before ended without a credential", async (t) => {
  t.after(() => { delete process.env.NPM_TOKEN; });
  cancelled([]);
  process.env.NPM_TOKEN = "synthetic-cancel";
  commands.runs.cut.run.detail = `the provider failed with ${process.env.NPM_TOKEN}`;
  assert.equal((await inherit("cut").run()).ended, "the provider failed with [secret]");
});

test("a draft that a cancelled coder had committed is no lost work", async () => {
  write("draft", "work");
  const kept = await tree(worktree).run();
  git(worktree, "add", "draft");
  git(worktree, "commit", "-qm", "feat: finish the draft");
  commands.threads.writer = { threadId: "writer", status: "interrupted", activeRunId: null, updatedAt: new Date().toISOString() };
  cancelled([{ name: "keep-ci-1", kind: "step", status: "completed" }, { name: "coder-2", kind: "agent", status: "cancelled", threadId: "writer" }], kept);
  assert.deepEqual(await goOn(), await tree(worktree).run());
});

test("an edit of a draft by the cancelled coder goes on with the next loop, and a later one waits for a person", async () => {
  write("draft", "first");
  const kept = await tree(worktree).run();
  write("draft", "second");
  commands.threads.writer = { threadId: "writer", status: "interrupted", activeRunId: null, updatedAt: new Date(Date.now() - 4999).toISOString() };
  cancelled([{ name: "coder-2", kind: "agent", status: "cancelled", threadId: "writer" }], kept);
  assert.deepEqual(await goOn(), await tree(worktree).run());
  await setTimeout(20);
  rmSync(join(worktree, "draft"));
  await assert.rejects(goOn(), /a part of the work that the run had left uncommitted in \S+ before is gone or changed/);
});

const cutAfter = () => {
  commands.threads.writer = { threadId: "writer", status: "interrupted", activeRunId: null, updatedAt: new Date(Date.now() - 4999).toISOString() };
  return [{ name: "coder-2", kind: "agent", status: "cancelled", threadId: "writer" }];
};

test("a draft lost from the index after the coder stopped waits for its author", async () => {
  write("fixture", "draft");
  git(worktree, "add", "fixture");
  write("fixture", "baseline");
  const kept = await tree(worktree).run();
  assert.equal(git(worktree, "show", ":fixture"), "draft");
  cancelled(cutAfter(), kept);
  await setTimeout(20);
  git(worktree, "restore", "--staged", "fixture");
  assert.equal((await tree(worktree).run()).dirty, 0);
  await assert.rejects(goOn(), /cut short/);
});

test("a commit of another file does not hide a later loss of a draft", async () => {
  write("draft", "work");
  const kept = await tree(worktree).run();
  write("fixture", "feature");
  git(worktree, "commit", "-qam", "feat: feature");
  cancelled(cutAfter(), kept);
  await setTimeout(20);
  rmSync(join(worktree, "draft"));
  await assert.rejects(goOn(), /cut short/);
});

test("a person who unstages an added file after a cancelled coder must answer for it", async () => {
  write("報告 file", "draft");
  git(worktree, "add", "報告 file");
  const kept = await tree(worktree).run();
  cancelled(cutAfter(), kept);
  await setTimeout(20);
  git(worktree, "restore", "--staged", "報告 file");
  await assert.rejects(goOn(), /cut short/);
});

test("the next loop keeps a draft that the cancelled summary changed", async () => {
  write("draft", "first");
  const kept = await tree(worktree).run();
  write("draft", "from summary");
  const [agent] = cutAfter();
  const steps = [{ name: "keep-ci-1", kind: "step", status: "completed" }, { name: "summary/checkout", kind: "step", status: "completed" }, { ...agent, name: "summary" }];
  cancelled(steps, kept);
  assert.deepEqual(await goOn(), await tree(worktree).run());
});

test("a summary that looked at no worktree is no reason to take a file that somebody wrote before it", async () => {
  const [agent] = cutAfter();
  const summary = { name: "summary", kind: "agent", status: "completed", threadId: "summary", endedAt: new Date().toISOString() };
  commands.threads.summary = { threadId: "summary", status: "completed", activeRunId: null, updatedAt: summary.endedAt };
  cancelled([agent, summary], at, agent.name);
  await setTimeout(20);
  write("personal", "mine");
  await assert.rejects(goOn(), /personal in \S+ is newer/);
});

test("a rename that a person unstages after the coder is visible under the new name", async () => {
  git(worktree, "mv", "fixture", "定 価");
  write("fixture", "baseline");
  const kept = await tree(worktree).run();
  assert.match(git(worktree, "diff", "--cached", "--name-status"), /^R100/);
  cancelled(cutAfter(), kept);
  await setTimeout(20);
  git(worktree, "restore", "--staged", ".");
  await assert.rejects(goOn(), /cut short/);
});

test("a late loss of a draft whose folder is no text still blocks the next loop", async () => {
  const folder = Buffer.concat([Buffer.from(worktree + "/"), Buffer.from([0xe9])]);
  mkdirSync(folder);
  const draft = Buffer.concat([folder, Buffer.from("/draft")]);
  writeFileSync(draft, "work");
  const kept = await tree(worktree).run();
  cancelled(cutAfter(), kept);
  await setTimeout(20);
  rmSync(draft);
  await assert.rejects(goOn(), /cut short/);
});

test("the next loop keeps a link the cancelled coder pointed at its own checkout", async () => {
  const link = join(worktree, "latest");
  symlinkSync("old", link);
  const kept = await tree(worktree).run();
  rmSync(link);
  symlinkSync(".", link);
  cancelled(cutAfter(), kept);
  assert.deepEqual(await goOn(), await tree(worktree).run());
});

test("a submodule whose new commit the cancelled coder had committed is no lost work", async () => {
  git(worktree, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo(`lib-${runs}`), "lib");
  git(worktree, "commit", "-qm", "feat: add a part");
  at = await tree(worktree).run();
  git(join(worktree, "lib"), "commit", "--allow-empty", "-qm", "feat: update");
  const kept = await tree(worktree).run();
  git(worktree, "commit", "-qam", "feat: update the part");
  cancelled(cutAfter(), kept);
  assert.deepEqual(await goOn(), await tree(worktree).run());
});
