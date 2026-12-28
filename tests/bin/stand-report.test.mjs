// The report of the stands T3 still records (bin/stand-report.mjs), whole, with `t3` and `docker` played by the test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BUN_FLAGS } from "../../workflows/src/engine/tools.mjs";

const script = fileURLToPath(new URL("../../workflows/bin/stand-report.mjs", import.meta.url));
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "stand-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, data) => writeFileSync(join(dir, name), data, { mode: 0o755 });
  write("t3", `#!/bin/sh
case "$*" in
  'workflow store list stands/ --json') exec /bin/cat stands ;;
  'workflow list --limit 500 --json') exec /bin/cat runs ;;
  'workflow list --limit 500 --before r499 --json') exec /bin/cat older ;;
  *) exit 1 ;;
esac
`);
  write("docker", `#!/bin/sh
[ "$*" = 'ps --quiet --filter label=com.docker.compose.project=demo-m1' ] || exit 1
echo trial-container
`);
  const tag = "program-demo";
  const stand = { key: "stands/owner/demo-m1", value: { env: { STAND_EVIDENCE: join(dir, "evidence-demo-m1", "1-2"), TOKEN: "secret environment" } } };
  const program = { workflow: "program", tags: [tag], result: null };
  write("stands", JSON.stringify([stand]));
  write("runs", JSON.stringify([
    { ...program, runId: "owner", status: "completed", result: { next: "starting", report: "secret result" } },
    { ...program, runId: "starting", tags: [], status: "running" },
    { ...program, runId: "previous", retired: true, status: "paused" },
    { ...program, runId: "unrelated", tags: ["program-other"], status: "running" },
    { ...program, runId: "other-workflow", workflow: "epic", status: "waiting" },
  ]));
  const run = () => spawnSync(process.execPath, [...BUN_FLAGS, script], { encoding: "utf8", cwd: dir, env: { PATH: dir, HOME: dir } });
  return { dir, write, run, stand };
}

test("reports the program result, continuations, containers and this stand attempt's files", (t) => {
  const { dir, run } = fixture(t);
  for (const [tag, name] of [["1-1", "stack-up.out"], ["1-2", "stack-build.log"], ["1-2", "stack-e2e.out"], ["1-2", "stack-e2e-1-2-again.log"], ["1-2", "secret-file"]]) {
    const path = join(dir, ".t3/workflow-files/owner/stand-demo-m1", tag);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, name), "secret log");
  }
  const { status, stdout, stderr } = run();
  assert.equal(status, 0, stderr);
  assert.match(stdout, /run owner: completed \| run result: present/);
  assert.match(stdout, /starting \(running\), previous \(paused, retired\)/);
  assert.match(stdout, /Compose project demo-m1\): 1/);
  for (const name of ["stack-build.log", "stack-e2e-1-2-again.log", "stack-e2e.out"])
    assert.ok(stdout.includes(join(dir, ".t3/workflow-files/owner/stand-demo-m1/1-2", name)));
  assert.doesNotMatch(stdout + stderr, /1-1|unrelated|other-workflow|secret/);
});

test("all check and owner preview tags identify only the saved attempt", (t) => {
  const { dir, write, run, stand } = fixture(t);
  for (const tag of ["2", "2-again1", "2-3-written", "2-3-fixed", "2-3-other"]) {
    const folder = join(dir, ".t3/workflow-files/owner/stand-demo-m1", tag);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "stack-down.log"), "secret log");
    stand.value.env.STAND_EVIDENCE = join(dir, "evidence-demo-m1", tag);
    write("stands", JSON.stringify([stand]));
    const { status, stdout, stderr } = run();
    assert.equal(status, 0, stderr);
    assert.equal(stdout.split("Saved stack logs: ")[1].trimStart().split("\n")[0],
      tag.endsWith("other") ? "unknown (invalid attempt)" : join(folder, "stack-down.log"));
  }
});

test("a stand and its continuations can lie on opposite sides of a page", (t) => {
  const { write, run } = fixture(t);
  const recent = Array.from({ length: 500 }, (_, n) => ({ runId: `r${n}`, workflow: "epic" }));
  recent[0] = { runId: "current", workflow: "program", status: "running" };
  write("runs", JSON.stringify(recent));
  write("older", JSON.stringify([{ runId: "owner", workflow: "program", status: "completed", result: { next: "current" } }]));
  const { status, stdout, stderr } = run();
  assert.equal(status, 0, stderr);
  assert.match(stdout, /run owner: completed .+\n +Related program runs: current \(running\)/);
});

test("distinguishes missing evidence from zero containers and an empty run result", (t) => {
  const { write, run } = fixture(t);
  write("runs", "[]");
  write("docker", "#!/bin/sh\nexit 1\n");
  let output = run();
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /run owner: unknown \| run result: unknown/);
  assert.match(output.stdout, /unknown \(Docker unavailable\)/);
  assert.match(output.stdout, /stack logs: none found/);

  write("runs", JSON.stringify([{ runId: "owner", workflow: "program", status: "stopped", result: null }]));
  write("docker", "#!/bin/sh\nexit 0\n");
  output = run();
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /run owner: stopped \| run result: absent/);
  assert.match(output.stdout, /Compose project demo-m1\): 0/);
});

test("empty store skips run history and T3 read failures keep values private", (t) => {
  const { write, run } = fixture(t);
  write("runs", "secret invalid JSON");
  const broken = run();
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /Could not read t3 workflow list --limit 500 --json/);
  assert.doesNotMatch(broken.stdout + broken.stderr, /secret/);
  write("stands", "[]");
  const empty = run();
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /No stand records/);
});
