// A failed cancel or interrupted recovery keeps the checkout on its milestone branch.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { git, records } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { dir, repo, cleanup: removeFiles } = sandbox("stand-cleanup");
const root = repo("product", { files: { stop: 'echo down; test -f "$EPIC_STATE/clean"' } });
after(() => {
  process.chdir(dirname(dir));
  removeFiles();
});
process.env.TMPDIR = dir;
process.env.PATH = `${dir}:${process.env.PATH}`;
// Resolve a relative T3CODE_HOME in the directory where the server started.
process.chdir(join(dir, "o"));
process.env.T3CODE_HOME = "server";
mkdirSync("server");
const row = { workflow: "program", id: "owner", status: "cancelled", endedAt: "then" };
const child = { workflow: "review-loop", id: "child", key: "owner/e2e", status: "running", endedAt: null };
T3.runs = ({ workflow }) => Effect.succeed(workflow === "program" ? [row] : [child]);
T3.cancel = () => Effect.void;
writeFileSync(join(dir, "t3"), `#!/bin/sh
cd "$T3CODE_HOME" || exit 1
case "$*" in
  "workflow show owner --json") cat "$HOME/journal" ;;
  "workflow show child --json") cat "$HOME/child" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
writeFileSync(join(dir, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
const { default: program } = await import("../../workflows/program.mjs");
const { claim } = await import("../../workflows/src/runs/ownership.mjs");
const { endStuck } = await import("../../workflows/src/program/resume.mjs");

const key = "stands/owner/p-m1";
const stand = {
  head: git(root, "rev-parse", "HEAD"), cwd: root, up: "exit 1", down: "sh stop",
  env: { EPIC_STATE: dir, PATH: process.env.PATH, EPIC_ID: "p-m1", EPIC_EVIDENCE: join(dir, "epic-p-m1", "1-2") },
};
const cancel = () => program.onEnd({ root, program: "p", thread: "notice" }, { id: "owner", outcome: "cancelled" }).run();
const journal = (status, attempts = 1) => writeFileSync(join(dir, "journal"), JSON.stringify({
  run: { ...row, version: program.version }, steps: [{ name: "onEnd", status, attempts }],
}));
const notice = "notifications/notice/owner/cancelled";
const { entry } = T3.store;

test("a cancel waits for its running child, and a failed cleanup holds the checkout until the child's stop is verified", async () => {
  await claim(root, { id: row.id }).run();
  records.set("children/review-loop/owner/e2e", { parent: row.id, id: child.id, workflow: child.workflow, key: child.key });
  journal("running");
  writeFileSync(join(dir, "child"), JSON.stringify({ run: child, steps: [] }));
  await assert.rejects(cancel(), /Run child is running/);
  journal("failed");
  await assert.rejects(endStuck("p", "next").run(), /Cleanup failed/);
  await assert.rejects(claim(root, { id: "next" }).run(), /Cleanup failed/);
  // After all retries, only a verified child stop permits cleanup to continue.
  journal("failed", 4);
  await assert.rejects(claim(root, { id: "next" }).run(), /child child still active/);
  Object.assign(child, { status: "cancelled", endedAt: "now" });
  writeFileSync(join(dir, "child"), JSON.stringify({
    run: child, steps: [{ name: "onEnd", status: "failed", attempts: 4 }],
  }));
  await assert.rejects(endStuck("p", "next").run(), /Cleanup failed: t3 workflow show child/);
  records.set("cancellation/child", "draining");
  await endStuck("p", "next").run();
  assert.ok(!records.has("children/review-loop/owner/e2e"));
});

test("a cancel of that run whose stand does not stop tells the owner and keeps the stand's record", async () => {
  journal("running");
  records.set(key, stand);
  writeFileSync(join(root, "stop"), "exit 0");
  await cancel();
  assert.match(records.get(notice), /did not stop[^]*worktrees remain reserved/);
  const output = join(dir, "stand-p-m1", "1-2", "stack-down.out");
  assert.equal(readFileSync(output, "utf8"), "down\ndown\n");
  assert.ok(records.has(key));
});

test("recovery refuses the checkout of that stand even after a successful onEnd, or if none can run", async () => {
  for (const retired of [false, true]) {
    const run = { ...row, version: retired ? 1 : program.version };
    const steps = retired ? [] : [{ name: "onEnd", status: "completed" }];
    writeFileSync(join(dir, "journal"), JSON.stringify({ run, steps }));
    await assert.rejects(endStuck("p", "next").run(), /did not stop/);
    await assert.rejects(claim(root, { id: "other" }).run(), /still belongs to a stand of run owner/);
    assert.ok(records.has(key));
  }
});

// Cleanup can fail during snapshot creation, during the stop and delivery
// together, or just during delivery. Each starts without a prior receipt.
for (const fault of ["snapshot", "stop", "delivery"]) {
  test(`a cancel that fails at the ${fault} leaves its stand to recovery, which stops it and frees the checkout for the next run`, async () => {
    records.clear();
    await claim(root, { id: row.id }).run();
    records.set(key, stand);
    records.set("stands/owner-other/p-m1", stand);
    if (fault === "delivery") writeFileSync(join(dir, "clean"), "");
    journal("running");
    if (fault === "snapshot") {
      renameSync(root, root + "-offline");
      await cancel();
      assert.match(records.get(notice), /could not run: git clone[^]*worktrees remain reserved/);
      renameSync(root + "-offline", root);
    } else {
      T3.store.entry = (key, schema) => key === notice
        ? { set: () => Effect.fail(new Error("Cannot save notice")) } : entry(key, schema);
      const attempts = fault === "stop" ? 4 : 1;
      for (let n = 0; n < attempts; n++) await assert.rejects(cancel(), /Cannot save notice/);
      T3.store.entry = entry;
    }
    journal("failed");
    if (fault !== "delivery") {
      await assert.rejects(endStuck("p", "next").run(), /did not stop/);
      await assert.rejects(claim(root, { id: "next" }).run(), /still belongs to a stand/);
      writeFileSync(join(dir, "clean"), "");
    }
    await endStuck("p", "next").run();
    assert.ok(!records.has(key));
    assert.ok(records.has("stands/owner-other/p-m1"));
    await claim(root, { id: "next" }).run();
    await cancel();
    assert.deepEqual(records.get(`worktrees${root}`), ["next"]);
    rmSync(join(dir, "clean"));
  });
}
