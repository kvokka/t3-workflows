// How a command of a project ends: by itself, at its limit with its whole process group, or with more output than is kept.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sandbox } from "../support/repos.mjs";
import "../support/runtime.mjs";

const { execSeconds, runScript } = await import("../../workflows/src/engine/exec.mjs");
const { dir: tmp, cleanup } = sandbox("script-timeout");
const cwd = join(tmp, "o", "project");
mkdirSync(cwd, { recursive: true });
const start = `sh -c "trap '' TERM; exec sleep 60" & echo $! > child.pid`;
const alive = (pid) => {
  try {
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch (cause) {
    if (cause.code === "ENOENT") return false;
    throw cause;
  }
};
after(cleanup);

test("transfers, checkouts and commits with hooks get more time than a local read", () => {
  assert.deepEqual([["git", ["push"]], ["git", ["commit"]], ["gh", ["api"]], ["git", ["rev-parse"]], ["t3", ["thread"]]]
    .map(([file, args]) => execSeconds(file, args)), [600, 600, 600, 60, 60]);
});

test("capturing timeout diagnostics preserves SIGPIPE in project commands", async () => {
  const broken = await runScript("kill -PIPE $$; exit 0", cwd).run();
  assert.equal(broken.code, 141);
  assert.equal(broken.timedOut, false);
});

test("a signal that ends the script before its budget is no timeout, and the shell's diagnostic stays with the command output", async () => {
  for (const log of [undefined, join(tmp, "ci.log")]) {
    const killed = await runScript("kill -KILL $$", cwd, { seconds: 3, log }).run();
    assert.equal(killed.code, 137);
    assert.equal(killed.timedOut, false);
    assert.ok((log ? readFileSync(log, "utf8") : killed.out).trim());
  }
});

test("the service inherits both output streams, and only a script cut short takes its service down with it", async () => {
  for (const [end, code] of [["wait", null], ["exit 0", 0], ["echo diagnostic >&2; exit 124", 124], ["exit 137", 137]]) {
    const result = await runScript(`${start}; ${end}`, cwd, { seconds: 1 }).run();
    const pid = Number(readFileSync(join(cwd, "child.pid"), "utf8"));
    try {
      if (code === null) {
        assert.ok([124, 137].includes(result.code));
        assert.equal(result.timedOut, true);
        for (let i = 0; alive(pid) && i < 50; i++) await delay(10);
        assert.equal(alive(pid), false, `child ${pid} still runs after ${JSON.stringify(result)}`);
      } else {
        assert.equal(result.code, code);
        assert.equal(result.timedOut, false);
        assert.equal(alive(pid), true);
        execFileSync("flock", ["-n", cwd, "true"]); // The service must not keep the writer lock.
      }
    } finally {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  }
});

test("a folder that is missing is reported as it is, not as a timeout", async () => {
  const missing = await runScript("true", join(cwd, "missing")).run();
  assert.equal(missing.timedOut, false);
  assert.match(missing.out, /ENOENT/);
});

test("an output past the capture limit fails the script and says so", async () => {
  // A sparse output file crosses the capture limit without writing a large test fixture.
  const noisy = await runScript(`node -e 'require("fs").ftruncateSync(2, 1 << 27)'`, cwd).run();
  assert.notEqual(noisy.code, 0);
  assert.match(noisy.out.slice(-100), /output exceeded/);
});
