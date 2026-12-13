// Stop just the worker. Its script and any replay run in the test's own project.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { git } from "./test-runtime.mjs";

const { git: runGit, runScript, standOf } = await import("./shell.mjs");
const { prepareWorktree } = await import("./epic-repos.mjs");
const { stopStands } = await import("./program-stack.mjs");
const tmp = mkdtempSync(join(tmpdir(), "script-replay-"));
const cwd = join(tmp, "o", "root");
const alias = join(tmp, "alias");
const order = join(tmp, "order");
process.env.HOME = process.env.TMPDIR = tmp;
const worker = `
  import { git } from "${new URL("./test-runtime.mjs", import.meta.url)}";
  import { runScript } from "${new URL("./shell.mjs", import.meta.url)}";
  import { prepareWorktree } from "${new URL("./epic-repos.mjs", import.meta.url)}";
  const cwd = process.cwd();
  if (process.argv[1] === "setup") await prepareWorktree(cwd, "program/new", git(cwd, "rev-parse", "HEAD"), undefined, { id: "run" }).run();
  else await runScript(process.argv[1], cwd, { seconds: Number(process.argv[2]) }).run();
`;
const crash = async (script, seconds = 10) => {
  const wrapper = spawn(process.execPath, ["--input-type=module", "-e", worker, script, String(seconds)], { cwd, stdio: "inherit" });
  const exited = once(wrapper, "exit");
  try {
    for (let i = 0; i < 500 && !existsSync(order) && wrapper.exitCode === null; i++) await delay(10);
    assert.equal(readFileSync(order, "utf8"), "start\n");
  } finally {
    wrapper.kill("SIGKILL");
    assert.deepEqual(await exited, [null, "SIGKILL"]);
  }
};
const hold = 'echo start >> "$HOME/order"; while ! test -e "$HOME/release"; do sleep .02; done; echo finish >> "$HOME/order"';
const testCrash = async (retry, script = hold) => {
  const release = join(tmp, "release");
  await crash(script);
  try {
    // Release the orphan only after the replacement has had a chance to run.
    const releaseLater = delay(300).then(() => writeFileSync(release, ""));
    await Promise.all([retry(), releaseLater]);
    for (let i = 0; i < 100 && !readFileSync(order, "utf8").includes("finish"); i++) await delay(10);
    assert.equal(readFileSync(order, "utf8"), "start\nfinish\nretry\n");
  } finally {
    rmSync(order, { force: true });
    rmSync(release, { force: true });
  }
};
try {
  mkdirSync(cwd, { recursive: true });
  symlinkSync(cwd, alias);
  git(cwd, "init", "-q");
  git(cwd, "commit", "--allow-empty", "-qm", "test: baseline");
  const retry = 'echo retry >> "$HOME/order"';
  await testCrash(async () => {
    const result = await runScript(retry, alias, { log: join(tmp, "ci.log") }).run();
    assert.equal(result.code, 0);
  });

  git(cwd, "config", "core.hooksPath", tmp);
  writeFileSync(join(tmp, "post-checkout"), `#!/bin/sh\n${retry}\n`, { mode: 0o755 });
  await testCrash(() => runGit(cwd, "switch", "-c", "next").run());

  // Cancellation stops the stand from a private snapshot, sharing the original checkout's lock.
  const env = { HOME: tmp, PATH: process.env.PATH, EPIC_ID: "m1", EPIC_EVIDENCE: join(tmp, "epic-m1", "1") };
  const stand = { head: git(cwd, "rev-parse", "HEAD"), cwd, env, up: "true", down: retry };
  await standOf("run/m1").set(stand).run();
  await testCrash(() => stopStands("run").run());

  // A registered worktree can still be in its post-checkout hook. Setup waits for it.
  const setup = { name: "setup", command: retry, runOnWorktreeCreate: true };
  writeFileSync(join(cwd, "t3.json"), JSON.stringify({ scripts: [setup] }));
  git(cwd, "add", "t3.json");
  git(cwd, "commit", "-qm", "test: setup");
  writeFileSync(join(tmp, "post-checkout"), `#!/bin/sh\n${hold}\n`);
  await testCrash(() => prepareWorktree(cwd, "program/new", git(cwd, "rev-parse", "HEAD"), undefined, { id: "run" }).run(), "setup");

  // The original worker is no longer available to kill a descendant ignoring TERM.
  await crash(`sh -c 'trap "" TERM; echo start >> "$HOME/order"; sleep 1.2; echo late >> "$HOME/order"' & wait`, 1);
  const result = await runScript(`${retry}; sleep .4`, cwd).run();
  assert.equal(result.code, 0);
  assert.equal(readFileSync(order, "utf8"), "start\nretry\n");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
