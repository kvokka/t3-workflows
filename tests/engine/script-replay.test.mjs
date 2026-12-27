// A worker killed in the middle of a command, whose script goes on without it. Whatever needs the same checkout next,
// the replay of the step included, waits for that orphan. Only the worker is killed. Each scenario has its own project.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, afterEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { wordKey } from "../support/records.mjs";
import { CRASH, provenTo, sandbox } from "../support/repos.mjs";
import { commands, git, records } from "../support/runtime.mjs";

const { gitRegistering, tree } = await import("../../workflows/src/git/tree.mjs");
const { ciLogs } = await import("../../workflows/src/engine/files.mjs");
const { inherit } = await import("../../workflows/src/loop/continue.mjs");
const { runScript } = await import("../../workflows/src/engine/exec.mjs");
const { madeFor, onBranch } = await import("../../workflows/src/runs/ownership.mjs");
const { prepareWorktree, worktreeOf, worktreePath } = await import("../../workflows/src/runs/worktrees.mjs");
const { standOf, stopStands } = await import("../../workflows/src/program/stack.mjs");
const { placeOf } = await import("../../workflows/src/loop/setup.mjs");
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { dir: tmp, repo, cleanup } = sandbox("script-replay");
after(cleanup);
process.env.TMPDIR = tmp;
const order = join(tmp, "order"); // what the scripts did, a line each
const release = join(tmp, "release"); // the orphan ends once this exists
const hooks = join(tmp, "hooks");
mkdirSync(hooks);
afterEach(() => {
  for (const file of [order, release, join(hooks, "post-checkout")]) rmSync(file, { force: true });
});

const project = (name, files) => {
  const cwd = repo(name, { files });
  git(cwd, "config", "core.hooksPath", hooks);
  return cwd;
};
const headOf = (cwd) => git(cwd, "rev-parse", "HEAD");
const afterCheckout = (script) => writeFileSync(join(hooks, "post-checkout"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
const hold = 'echo start >> "$HOME/order"; while ! test -e "$HOME/release"; do sleep .02; done; echo finish >> "$HOME/order"';
const retry = 'echo retry >> "$HOME/order"';
const withSetup = { "t3.json": JSON.stringify({ scripts: [{ name: "setup", command: retry, runOnWorktreeCreate: true }] }) };

const worker = `
  import { git } from "${new URL("../support/runtime.mjs", import.meta.url)}";
  import { runScript } from "${new URL("../../workflows/src/engine/exec.mjs", import.meta.url)}";
  import { prepareWorktree } from "${new URL("../../workflows/src/runs/worktrees.mjs", import.meta.url)}";
  const cwd = process.cwd();
  process.env.HOME = process.env.TMPDIR; // that of the test, in place of one for this process alone
  if (process.argv[1] === "setup") await prepareWorktree(cwd, "program/new", git(cwd, "rev-parse", "HEAD"), undefined, { id: "run" }).run();
  else if (process.argv[1].includes("GH_TOKEN")) await runScript(process.argv[1], cwd, { env: { HOME: process.env.HOME, PATH: process.env.PATH, GH_TOKEN: "synthetic-build" },
    seconds: 10, secrets: ["GH_TOKEN"], keep: { folder: cwd + "-logs", name: "stack-build" } }).run();
  else await runScript(process.argv[1], cwd, { seconds: Number(process.argv[2]), log: process.argv[3] }).run();
`;
// Runs `script` in `cwd` (or sets a worktree up) in a worker of its own, which dies once the script has begun.
const crash = async (cwd, script, { seconds = 10, log = "" } = {}) => {
  const wrapper = spawn(process.execPath, ["--input-type=module", "-e", worker, script, String(seconds), log], { cwd, stdio: "inherit" });
  const exited = once(wrapper, "exit");
  try {
    // Shell redirection creates the file before echo writes the start signal.
    for (let i = 0; i < 500 && !statSync(order, { throwIfNoEntry: false })?.size && wrapper.exitCode === null; i++) await delay(10);
    assert.equal(readFileSync(order, "utf8"), "start\n");
  } finally {
    wrapper.kill("SIGKILL");
    assert.deepEqual(await exited, [null, "SIGKILL"]);
  }
};
// `next` begins while the orphan of a crash still runs, and does its work only after it.
const testCrash = async (cwd, next, { script = hold, log, wait = 300 } = {}) => {
  await crash(cwd, script, { log });
  try {
    // Release the orphan only after the replacement has had a chance to run.
    const releaseLater = delay(wait).then(() => writeFileSync(release, ""));
    await Promise.all([next(), releaseLater]);
    assert.equal(readFileSync(order, "utf8"), "start\nfinish\nretry\n");
  } finally {
    // Also after a failure the orphan ends before the next scenario begins.
    writeFileSync(release, "");
    for (let i = 0; i < 100 && !readFileSync(order, "utf8").includes("finish"); i++) await delay(10);
  }
};

test("a script waits for the orphan a killed worker left in its checkout, also when it comes by another path", async () => {
  const cwd = project("alias");
  const alias = join(tmp, "alias");
  symlinkSync(cwd, alias);
  await testCrash(cwd, async () => {
    const result = await runScript(retry, alias, { log: join(tmp, "alias.log") }).run();
    assert.equal(result.code, 0);
  });
});

test("a build whose worker was killed leaves no credential in its files, which its own shell cleans", async () => {
  const cwd = project("build");
  await testCrash(cwd, () => runScript(retry, cwd).run(), { script: `echo "to $GH_TOKEN"; echo "from $GH_TOKEN" >&2; ${hold}` });
  const logs = `${cwd}-logs`;
  const [folder, ...more] = readdirSync(logs);
  assert.deepEqual([more, ["out", "err"].map((file) => readFileSync(join(logs, folder, file), "utf8"))], [[], ["to [secret]\n", "from [secret]\n"]]);
});

test("a build that loses its worker and its shell leaves no credential on the disk", async () => {
  const cwd = project("lost");
  await crash(cwd, `echo "$GH_TOKEN"; echo "$GH_TOKEN" >&2; echo start >> "$HOME/order"; while ! test -e "$HOME/release"; do sleep .02; done; ${CRASH}`);
  const logs = `${cwd}-logs`;
  const kept = () => readdirSync(logs, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8")).join("");
  assert.equal(kept(), "");
  writeFileSync(release, "");
  assert.equal((await runScript(retry, cwd).run()).code, 0);
  assert.equal(kept(), "");
});

test("after a cancellation the next run gets the checkout only once the orphaned CI has left it, and replays no command", async () => {
  const cwd = project("cancelled");
  const input = { project: cwd };
  const show = (status) => { commands.runs.old = { run: { status: "cancelled", endedAt: "now" }, steps: [{ name: "onEnd", status }] }; };
  await placeOf(input, null, "old").run();
  let next;
  await testCrash(cwd, async () => {
    show("running");
    await loop.onEnd(input, { outcome: "cancelled", id: "old" }).run();
    assert.equal(records.get("cancellation/old"), "idle");
    show("completed");
    next = await placeOf(input, null, "next").run().catch((e) => e.message);
    appendFileSync(order, "retry\n");
  }, { script: `${hold}; touch late`, log: join(tmp, "old.log") });
  assert.match(next, /1 uncommitted paths/);
});

test("the loop after a cancelled one takes what its orphaned CI left, by the end that this has once it has gone", async () => {
  const cwd = project("orphan");
  const log = join(ciLogs("old"), "ci-1-x", "ci.log");
  mkdirSync(dirname(log), { recursive: true });
  records.set("review-loop/runs/old", { task: "Paint", base: git(cwd, "rev-parse", "HEAD"), branch: "main", worktree: cwd, common: join(cwd, ".git"), history: [], gaps: [],
    evidence: [], feedback: "", answers: [], round: 1 });
  const word = { run: "old", at: await tree(cwd).run(), writer: "ci-1" };
  records.set(wordKey(cwd), word);
  commands.runs.old = { run: { runId: "old", workflow: "review-loop", status: "cancelled", endedAt: "now" }, steps: [{ name: "onEnd", status: "completed" }] };
  let next, inherited;
  await testCrash(cwd, async () => {
    inherited = await inherit("old").run();
    next = await placeOf({ project: cwd, parent: { branch: "main", epic: {} } }, inherited, "next").run().catch((cause) => cause);
    appendFileSync(order, "retry\n");
  }, { script: `${hold}; echo made > late`, log });
  assert.equal(next.at?.dirty, 1, next.message);
  // What comes after its end belongs to somebody else.
  await delay(20);
  writeFileSync(join(cwd, "late"), "mine");
  for (const key of [...records.keys()]) if (key.startsWith("worktrees/")) records.delete(key);
  records.set(wordKey(cwd), word);
  await assert.rejects(placeOf({ project: cwd, parent: { branch: "main", epic: {} } }, inherited, "after").run(), /late in \S+ is newer/);
});

test("while the old CI still runs, one other checkout starts at once and a third waits, though it holds its own checkout's lock", async () => {
  const ci = (name, command, seconds = 10) => {
    const path = join(tmp, "ci", name);
    mkdirSync(path, { recursive: true });
    return runScript(command, path, { seconds, log: join(tmp, `${name}.log`) }).run();
  };
  const busy = join(tmp, "busy");
  const peer = ci("peer", 'touch "$HOME/busy"; while test -e "$HOME/busy"; do sleep .02; done');
  try {
    for (let i = 0; i < 500 && !existsSync(busy); i++) await delay(10);
    assert.ok(existsSync(busy));
    // Both slots stay taken longer than the next command's entire execution budget.
    await testCrash(project("ci"), async () => {
      const began = Date.now();
      const result = await ci("next", retry, 1);
      assert.ok(Date.now() - began > 1000);
      assert.deepEqual(result, { code: 0, timedOut: false });
    }, { log: join(tmp, "orphan.log"), wait: 1300 });
  } finally {
    rmSync(busy, { force: true });
    assert.equal((await peer).code, 0);
  }
});

test("a script that still waits for its turn when its worker is killed never begins, and the next one takes its place", async () => {
  const cwd = project("waiting");
  const other = spawn("flock", [cwd, "sh", "-c", "echo held; read -r _"], { stdio: ["pipe", "pipe", "inherit"] });
  await once(other.stdout, "data");
  const wrapper = spawn(process.execPath, ["--input-type=module", "-e", `
    import "${new URL("../support/runtime.mjs", import.meta.url)}";
    import { runScript } from "${new URL("../../workflows/src/engine/exec.mjs", import.meta.url)}";
    await runScript('echo start >> "$HOME/order"', process.cwd(), { check: async () => {} }).run();
  `], { cwd, stdio: "inherit" });
  const waiting = () => readdirSync("/proc").some((pid) => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(cwd) && Number(pid) !== other.pid; } catch { return false; } });
  for (let i = 0; i < 500 && !waiting(); i++) await delay(10);
  assert.ok(waiting());
  wrapper.kill("SIGKILL");
  await once(wrapper, "exit");
  other.stdin.end();
  const { code } = await runScript(retry, cwd, { check: async () => {} }).run();
  assert.deepEqual([code, readFileSync(order, "utf8")], [0, "retry\n"]);
});

test("a git command whose hook writes waits for the orphan too", async () => {
  const cwd = project("hook");
  afterCheckout(retry);
  await testCrash(cwd, () => gitRegistering({ reads: true, hooks: true }, cwd, cwd, "switch", "-c", "next").run());
});

test("a look at a worktree that a workflow made waits for the orphan there, and never sees its work half done", async () => {
  const cwd = project("looked");
  provenTo(cwd, "program/looked");
  await testCrash(cwd, async () => {
    await onBranch({ worktree: cwd, branch: "main", clean: true, creator: "program/looked" }).run();
    appendFileSync(order, "retry\n");
  }, { script: `touch half; ${hold}; rm half` });
});

test("cancellation stops the stand from a private snapshot, sharing the original checkout's lock", async () => {
  const cwd = project("stand");
  const env = { HOME: tmp, PATH: process.env.PATH, STAND_ID: "m1", STAND_EVIDENCE: join(tmp, "evidence-m1", "1") };
  await standOf("run/m1").set({ head: headOf(cwd), cwd, env, up: "true", down: `test "$PWD" != "${cwd}" && ${retry}` }).run();
  await testCrash(cwd, () => stopStands("run").run());
});

test("setup waits for a registered worktree that is still in its post-checkout hook", async () => {
  const cwd = project("pending", withSetup);
  afterCheckout(hold);
  await testCrash(cwd, () => prepareWorktree(cwd, "program/new", headOf(cwd), undefined, { id: "run" }).run(), { script: "setup" });
});

test("a nonzero post-checkout leaves a clean, locked registration, and after the repair only the failed worktree is made again and set up", async () => {
  const cwd = project("broken", withSetup);
  const branch = "epic/broken";
  const prepare = () => worktreeOf(cwd, branch, headOf(cwd), undefined, { id: "broken" }).run();
  afterCheckout("echo failed >&2\nexit 9");
  await assert.rejects(prepare(), /failed/);
  await assert.rejects(prepare(), /post-checkout/);
  const path = await worktreePath(cwd, branch).run();
  assert.equal(await madeFor(path, branch).run(), false);
  assert.match(git(cwd, "worktree", "list", "--porcelain"), /locked T3 worktree setup epic\/broken/);
  assert.equal(existsSync(order), false);
  // After repair, recreate only the failed worktree and keep the branch.
  afterCheckout('echo fixed >> "$HOME/order"');
  git(cwd, "worktree", "unlock", path);
  git(cwd, "worktree", "remove", path);
  assert.equal((await prepare()).path, path);
  assert.equal(readFileSync(order, "utf8"), "fixed\nretry\n");
});

test("a hook that leaves the right commit on another branch fails the worktree before its setup", async () => {
  const cwd = project("moved", withSetup);
  git(cwd, "branch", "personal-work");
  afterCheckout("git symbolic-ref HEAD refs/heads/personal-work");
  await assert.rejects(worktreeOf(cwd, "epic/moved", headOf(cwd), undefined, { id: "moved" }).run(), /personal-work/);
  assert.equal(existsSync(order), false);
});

test("a script waits out a descendant that ignores TERM after its worker is gone", async () => {
  const cwd = project("descendant");
  await crash(cwd, `sh -c 'trap "" TERM; echo start >> "$HOME/order"; sleep 1.2; echo late >> "$HOME/order"' & wait`, { seconds: 1 });
  const result = await runScript(`${retry}; sleep .4`, cwd).run();
  assert.equal(result.code, 0);
  assert.equal(readFileSync(order, "utf8"), "start\nretry\n");
});
