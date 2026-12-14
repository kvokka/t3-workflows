import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import "./test-runtime.mjs";

const { execSeconds, runScript } = await import("./shell.mjs");
// Transfers, checkouts and commits with hooks get more time than a local read.
assert.deepEqual([["git", ["push"]], ["git", ["commit"]], ["gh", ["api"]], ["git", ["rev-parse"]], ["t3", ["thread"]]]
  .map(([file, args]) => execSeconds(file, args)), [600, 600, 600, 60, 60]);
const tmp = process.env.HOME = mkdtempSync(join(tmpdir(), "script-timeout-"));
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
try {
  // Capturing timeout diagnostics must preserve SIGPIPE in project commands.
  const broken = await runScript("kill -PIPE $$; exit 0", cwd).run();
  assert.equal(broken.code, 141);
  assert.equal(broken.timedOut, false);

  // A signal can end the script well before its budget. Keep the shell's diagnostic
  // with the command output, separate from timeout's own notice.
  for (const log of [undefined, join(tmp, "ci.log")]) {
    const killed = await runScript("kill -KILL $$", cwd, { seconds: 3, log }).run();
    assert.equal(killed.code, 137);
    assert.equal(killed.timedOut, false);
    assert.ok((log ? readFileSync(log, "utf8") : killed.out).trim());
  }

  // The service inherits both output streams. Only a script cut short takes its service down with it.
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

  const missing = await runScript("true", join(cwd, "missing")).run();
  assert.equal(missing.timedOut, false);
  assert.match(missing.out, /ENOENT/);

  // A sparse output file crosses the capture limit without writing a large test fixture.
  const noisy = await runScript(`node -e 'require("fs").ftruncateSync(2, 1 << 27)'`, cwd).run();
  assert.notEqual(noisy.code, 0);
  assert.match(noisy.out.slice(-100), /output exceeded/);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
