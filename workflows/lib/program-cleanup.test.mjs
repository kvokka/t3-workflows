// A failed cancel or interrupted recovery keeps the checkout on its milestone branch.
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { records } from "./test-runtime.mjs";

const dir = mkdtempSync(join(tmpdir(), "stand-cleanup-"));
const root = join(dir, "o", "product");
try {
  process.env.HOME = process.env.TMPDIR = dir;
  process.env.PATH = `${dir}:${process.env.PATH}`;
  mkdirSync(root, { recursive: true });
  const row = { workflow: "program", id: "owner", status: "cancelled", endedAt: "then" };
  T3.runs = ({ workflow }) => Effect.succeed(workflow === "program" ? [row] : []);
  writeFileSync(join(dir, "t3"), `#!/bin/sh
case "$*" in
  "workflow show owner --json") cat "$HOME/journal" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(dir, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const { default: program } = await import("../program.mjs");
  const { claim } = await import("./ownership.mjs");
  const { endStuck } = await import("./program-resume.mjs");

  const key = "stands/owner/p-m1";
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-qb", "main");
  writeFileSync(join(root, "stop"), 'echo down; test -f "$EPIC_STATE/clean"');
  git("add", "stop");
  git("-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "stand");
  const stand = {
    head: git("rev-parse", "HEAD"), cwd: root, up: "exit 1", down: "sh stop",
    env: { EPIC_STATE: dir, PATH: process.env.PATH, EPIC_ID: "p-m1", EPIC_EVIDENCE: join(dir, "epic-p-m1", "1-2") },
  };
  records.set("stands/owner-other/p-m1", stand);
  const cancel = () => program.onEnd({ root, program: "p", thread: "notice" }, { id: "owner", outcome: "cancelled" }).run();
  await claim(root, { id: row.id }).run();
  records.set(key, stand);
  writeFileSync(join(root, "stop"), "exit 0");
  await cancel();
  const notice = "notifications/notice/owner/cancelled";
  assert.match(records.get(notice), /did not stop[^]*worktrees remain reserved/);
  const output = join(dir, "stand-p-m1", "1-2", "stack-down.out");
  assert.equal(readFileSync(output, "utf8"), "down\ndown\n");
  assert.ok(records.has(key));
  assert.ok(!records.has("cleanup/owner"));

  // Recovery refuses a dirty handoff even after a successful onEnd, or if none can run.
  for (const retired of [false, true]) {
    const run = { ...row, version: retired ? 1 : program.version };
    const steps = retired ? [] : [{ name: "onEnd", status: "completed" }];
    writeFileSync(join(dir, "journal"), JSON.stringify({ run, steps }));
    await assert.rejects(endStuck("p", "next").run(), /did not stop/);
    await assert.rejects(claim(root, { id: "other" }).run(), /still belongs to a stand of run owner/);
    assert.ok(records.has(key));
  }
  writeFileSync(join(dir, "clean"), "");
  await endStuck("p", "next").run();
  assert.ok(!records.has(key));
  assert.ok(records.has("stands/owner-other/p-m1"));
  // The delivery error stays visible and retryable after the last stand is gone.
  const journal = (status) => writeFileSync(join(dir, "journal"), JSON.stringify({
    run: { ...row, version: program.version }, steps: [{ name: "onEnd", status }],
  }));
  journal("running");
  const { entry } = T3.store;
  T3.store.entry = (key, schema) => key === notice
    ? { set: () => Effect.fail(new Error("Cannot save notice")) } : entry(key, schema);
  await assert.rejects(cancel(), /Cannot save notice/);
  journal("failed");
  await endStuck("p", "next").run();
  await claim(root, { id: "next" }).run();
  T3.store.entry = entry;
  await cancel();
  assert.deepEqual(records.get(`worktrees${root}`), ["next"]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
