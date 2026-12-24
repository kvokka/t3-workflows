// Stop just the worker. Its script and any replay run in the test's own project.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { git, records } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { git: runGit, runScript } = await import("../../workflows/src/engine/shell.mjs");
const { madeFor, prepareWorktree, worktreeOf, worktreePath } = await import("../../workflows/src/runs/worktrees.mjs");
const { standOf, stopStands } = await import("../../workflows/src/program/stack.mjs");
const { placeOf } = await import("../../workflows/src/loop/setup.mjs");
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { dir: tmp, repo, cleanup } = sandbox("script-replay");
after(cleanup);
const cwd = repo("root");
const alias = join(tmp, "alias");
const order = join(tmp, "order");
process.env.HOME = process.env.TMPDIR = tmp;
const worker = `
  import { git } from "${new URL("../support/runtime.mjs", import.meta.url)}";
  import { runScript } from "${new URL("../../workflows/src/engine/shell.mjs", import.meta.url)}";
  import { prepareWorktree } from "${new URL("../../workflows/src/runs/worktrees.mjs", import.meta.url)}";
  const cwd = process.cwd();
  if (process.argv[1] === "setup") await prepareWorktree(cwd, "program/new", git(cwd, "rev-parse", "HEAD"), undefined, { id: "run" }).run();
  else await runScript(process.argv[1], cwd, { seconds: Number(process.argv[2]), log: process.argv[3] }).run();
`;
const crash = async (script, seconds = 10, log = "") => {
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
const hold = 'echo start >> "$HOME/order"; while ! test -e "$HOME/release"; do sleep .02; done; echo finish >> "$HOME/order"';
const testCrash = async (retry, script = hold, log, wait = 300) => {
  const release = join(tmp, "release");
  await crash(script, 10, log);
  try {
    // Release the orphan only after the replacement has had a chance to run.
    const releaseLater = delay(wait).then(() => writeFileSync(release, ""));
    await Promise.all([retry(), releaseLater]);
    for (let i = 0; i < 100 && !readFileSync(order, "utf8").includes("finish"); i++) await delay(10);
    assert.equal(readFileSync(order, "utf8"), "start\nfinish\nretry\n");
  } finally {
    rmSync(order, { force: true });
    rmSync(release, { force: true });
  }
};
symlinkSync(cwd, alias);
git(cwd, "config", "core.hooksPath", tmp);
process.env.PATH = `${tmp}:${process.env.PATH}`;
writeFileSync(join(tmp, "t3"), `#!/bin/sh
test "$*" = "workflow show old --json" || exit 1
cat "$HOME/journal"
`, { mode: 0o755 });
const retry = 'echo retry >> "$HOME/order"';
const input = { project: cwd };
const show = (status) => writeFileSync(join(tmp, "journal"), JSON.stringify({
  run: { status: "cancelled", endedAt: "now" }, steps: [{ name: "onEnd", status }],
}));

test("a script waits for the orphan a killed worker left in its checkout, also when it comes by another path", async () => {
  await testCrash(async () => {
    const result = await runScript(retry, alias, { log: join(tmp, "ci.log") }).run();
    assert.equal(result.code, 0);
  });
});

test("after a cancellation the next run gets the checkout only once the orphaned CI has left it, and replays no command", async () => {
  await placeOf(input, null, "old").run();
  let next;
  await testCrash(async () => {
    show("running");
    await loop.onEnd(input, { outcome: "cancelled", id: "old" }).run();
    assert.equal(records.get("cancellation/old"), "idle");
    show("completed");
    next = await placeOf(input, null, "next").run().catch((e) => e.message);
    appendFileSync(order, "retry\n");
  }, `${hold}; touch late`, join(tmp, "old.log"));
  assert.match(next, /1 uncommitted paths/);
  rmSync(join(cwd, "late"));
});

test("while the old CI still runs, one other checkout starts at once and a third waits, though it holds its own checkout's lock", async () => {
  const ci = (repo, command, seconds = 10) => {
    const path = join(tmp, "o", repo);
    mkdirSync(path);
    return runScript(command, path, { seconds, log: join(tmp, `${repo}.log`) }).run();
  };
  const busy = join(tmp, "busy");
  const peer = ci("peer", 'touch "$HOME/busy"; while test -e "$HOME/busy"; do sleep .02; done');
  try {
    for (let i = 0; i < 500 && !existsSync(busy); i++) await delay(10);
    assert.ok(existsSync(busy));
    // Both slots stay taken longer than the next command's entire execution budget.
    await testCrash(async () => {
      const began = Date.now();
      const result = await ci("next", retry, 1);
      assert.ok(Date.now() - began > 1000);
      assert.deepEqual(result, { code: 0, timedOut: false });
    }, hold, join(tmp, "orphan.log"), 1300);
  } finally {
    rmSync(busy, { force: true });
    assert.equal((await peer).code, 0);
  }
});

test("a git command whose hook writes waits for the orphan too", async () => {
  writeFileSync(join(tmp, "post-checkout"), `#!/bin/sh\n${retry}\n`, { mode: 0o755 });
  await testCrash(() => runGit(cwd, "switch", "-c", "next").run());
});

test("cancellation stops the stand from a private snapshot, sharing the original checkout's lock", async () => {
  const env = { HOME: tmp, PATH: process.env.PATH, EPIC_ID: "m1", EPIC_EVIDENCE: join(tmp, "epic-m1", "1") };
  const stand = { head: git(cwd, "rev-parse", "HEAD"), cwd, env, up: "true", down: retry };
  await standOf("run/m1").set(stand).run();
  await testCrash(() => stopStands("run").run());
});

test("setup waits for a registered worktree that is still in its post-checkout hook", async () => {
  const setup = { name: "setup", command: retry, runOnWorktreeCreate: true };
  writeFileSync(join(cwd, "t3.json"), JSON.stringify({ scripts: [setup] }));
  git(cwd, "add", "t3.json");
  git(cwd, "commit", "-qm", "test: setup");
  writeFileSync(join(tmp, "post-checkout"), `#!/bin/sh\n${hold}\n`);
  await testCrash(() => prepareWorktree(cwd, "program/new", git(cwd, "rev-parse", "HEAD"), undefined, { id: "run" }).run(), "setup");
});

test("a nonzero post-checkout leaves a clean, locked registration, and after the repair only the failed worktree is made again (with the setup script above)", async () => {
  const branch = "epic/broken";
  const path = await worktreePath(cwd, branch).run();
  const prepare = () => worktreeOf(cwd, branch, git(cwd, "rev-parse", "HEAD"), undefined, { id: "broken" }).run();
  writeFileSync(join(tmp, "post-checkout"), '#!/bin/sh\necho failed >&2\nexit 9\n');
  await assert.rejects(prepare(), /failed/);
  await assert.rejects(prepare(), /post-checkout/);
  assert.equal(await madeFor(path, branch).run(), false);
  assert.match(git(cwd, "worktree", "list", "--porcelain"), /locked T3 worktree setup epic\/broken/);
  assert.equal(existsSync(order), false);
  // After repair, recreate only the failed worktree and keep the branch.
  writeFileSync(join(tmp, "post-checkout"), '#!/bin/sh\necho fixed >> "$HOME/order"\n');
  git(cwd, "worktree", "unlock", path);
  git(cwd, "worktree", "remove", path);
  assert.equal((await prepare()).path, path);
  assert.equal(readFileSync(order, "utf8"), "fixed\nretry\n");
  rmSync(order);
});

test("a hook that leaves the right commit on another branch fails the worktree", async () => {
  git(cwd, "branch", "personal-work");
  writeFileSync(join(tmp, "post-checkout"), "#!/bin/sh\ngit symbolic-ref HEAD refs/heads/personal-work\n");
  const base = git(cwd, "rev-parse", "HEAD");
  await assert.rejects(worktreeOf(cwd, "epic/moved", base, undefined, { id: "moved" }).run(), /personal-work/);
  assert.equal(existsSync(order), false);
});

test("a script waits out a descendant that ignores TERM after its worker is gone", async () => {
  await crash(`sh -c 'trap "" TERM; echo start >> "$HOME/order"; sleep 1.2; echo late >> "$HOME/order"' & wait`, 1);
  const result = await runScript(`${retry}; sleep .4`, cwd).run();
  assert.equal(result.code, 0);
  assert.equal(readFileSync(order, "utf8"), "start\nretry\n");
});
