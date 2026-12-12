import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const script = fileURLToPath(new URL("./stand-diagnostics.mjs", import.meta.url));
test("CLI reports independent evidence without exposing store values or logs", () => {
  const dir = mkdtempSync(join(tmpdir(), "stand-diagnostics-"));
  try {
    mkdirSync(join(dir, "stand-demo", "1"), { recursive: true });
    writeFileSync(join(dir, "stand-demo", "1", "stack-up.out"), "secret log");
    writeFileSync(join(dir, "t3"), `#!/bin/sh
case "$3" in
  list) case "$4" in
    stands/) printf '%s' '[{"key":"stands/old/demo","value":{"env":{"TOKEN":"secret env"}}}]' ;;
    run-results/old) printf '%s' '[{"key":"run-results/old","value":{"secret":"secret result"}}]' ;;
    *) exit 1 ;;
  esac ;;
  --json) printf '%s' '[{"runId":"old","status":"completed","tags":["program-demo"]},{"runId":"next","status":"waiting","tags":["program-demo"]}]' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    writeFileSync(join(dir, "docker"), '#!/bin/sh\nprintf "container-id\\n"\n', { mode: 0o755 });
    const run = spawnSync(process.execPath, [script], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TMPDIR: dir } });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /run old: completed; result: present/);
    assert.match(run.stdout, /next \(waiting\)/);
    assert.match(run.stdout, /containers with project demo: 1/);
    assert.match(run.stdout, /1\/stack-up\.out/);
    assert.doesNotMatch(run.stdout, /secret/);
    writeFileSync(join(dir, "docker"), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const failed = spawnSync(process.execPath, [script], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TMPDIR: dir } });
    assert.equal(failed.status, 0);
    assert.match(failed.stdout, /unknown \(Docker unavailable\)/);
    writeFileSync(join(dir, "t3"), '#!/bin/sh\nprintf "secret error\\n" >&2\nexit 1\n', { mode: 0o755 });
    const broken = spawnSync(process.execPath, [script], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TMPDIR: dir } });
    assert.equal(broken.status, 1);
    assert.doesNotMatch(broken.stderr, /secret/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
