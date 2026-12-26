// The end of a cancelled program with a stand. While its cleanup fails or was interrupted, the checkout stays with the
// milestone's branch, and only a stop that is proven frees it for the next run.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { commands, git, records } from "../support/runtime.mjs";

const { default: program } = await import("../../workflows/program.mjs");
const { claim } = await import("../../workflows/src/runs/ownership.mjs");
const { endStuck } = await import("../../workflows/src/program/resume.mjs");

const KEY = "stands/owner/p-m1";
const NOTICE = "notifications/notice/owner/cancelled";
const { entry } = T3.store;

// The cancelled run `owner` of the program `p`, which holds the checkout `root` and brought up a stand there. The stop
// of that stand succeeds once the file `clean` is there. `journal` sets how its onEnd stands, `cancel` runs it.
// What the run that goes on with the program ends first. Only then does T3 know the program's issue, so a cancel reports nowhere.
const goOn = async () => {
  const issue = "https://github.com/o/product/issues/1";
  records.set("program/p/issue", { url: issue });
  try {
    return await endStuck("p", "next", issue).run();
  } finally {
    records.delete("program/p/issue");
  }
};
const cancelled = async (t) => {
  const { dir, repo, cleanup } = sandbox("stand-cleanup");
  const root = repo("product", { files: { stop: 'echo down; test -f "$STAND_STATE/clean"' } });
  const [cwd, { PATH }] = [process.cwd(), process.env];
  t.after(() => {
    process.chdir(cwd);
    process.env.PATH = PATH;
    delete process.env.T3CODE_HOME;
    T3.store.entry = entry;
    cleanup();
  });
  records.clear();
  Object.assign(commands, { on: null, gh: null });
  // A relative T3CODE_HOME starts at the directory the server started in.
  mkdirSync(join(dir, "server"));
  process.chdir(dir);
  process.env.T3CODE_HOME = "server";
  process.env.PATH = `${dir}:${PATH}`;
  writeFileSync(join(dir, "t3"), `#!/bin/sh
cd "$T3CODE_HOME" || exit 1
case "$*" in
  "workflow show owner --json") cat "$HOME/journal" ;;
  "workflow show child --json") cat "$HOME/child" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const row = { workflow: "program", id: "owner", status: "cancelled", endedAt: "then" };
  const runs = [row];
  T3.runs = ({ workflow }) => Effect.succeed(runs.filter((r) => r.workflow === workflow));
  T3.cancel = () => Effect.void;
  await claim(root, { id: row.id }).run();
  records.set(KEY, {
    head: git(root, "rev-parse", "HEAD"), cwd: root, up: "exit 1", down: "sh stop",
    env: { STAND_STATE: dir, PATH: process.env.PATH, STAND_ID: "p-m1", STAND_EVIDENCE: join(dir, "evidence-p-m1", "1-2") },
  });
  return {
    dir, root, runs,
    journal: (steps, version = program.version) => writeFileSync(join(dir, "journal"), JSON.stringify({ run: { ...row, version }, steps })),
    cancel: () => program.onEnd({ project: root, program: "p", thread: "notice" }, { id: "owner", outcome: "cancelled" }).run(),
  };
};
const onEnd = (status, attempts = 1) => [{ name: "onEnd", status, attempts }];

test("a cancel waits for its running child, and a failed cleanup holds the checkout until the child's stop is verified", async (t) => {
  const { dir, root, runs, journal, cancel } = await cancelled(t);
  records.delete(KEY);
  const child = { workflow: "review-loop", id: "child", key: "owner/e2e", status: "running", endedAt: null };
  const showChild = (steps) => writeFileSync(join(dir, "child"), JSON.stringify({ run: child, steps }));
  runs.push(child);
  records.set("children/review-loop/owner/e2e", { parent: "owner", id: child.id, workflow: child.workflow, key: child.key });
  journal(onEnd("running"));
  showChild([]);
  await assert.rejects(cancel(), /Run child is running/);
  journal(onEnd("failed"));
  await assert.rejects(goOn(), /Cleanup failed/);
  await assert.rejects(claim(root, { id: "next" }).run(), /Cleanup failed/);
  // After all retries, only a verified child stop permits cleanup to continue.
  journal(onEnd("failed", 4));
  await assert.rejects(claim(root, { id: "next" }).run(), /child child still active/);
  Object.assign(child, { status: "cancelled", endedAt: "now" });
  showChild(onEnd("failed", 4));
  await assert.rejects(goOn(), /Cleanup failed: t3 workflow show child/);
  records.set("cancellation/child", "draining");
  await goOn();
  assert.ok(!records.has("children/review-loop/owner/e2e"));
});

test("a cancel whose stand does not stop tells the owner, and keeps the stand's record and the checkout, whether its onEnd passed or cannot run", async (t) => {
  const { dir, root, journal, cancel } = await cancelled(t);
  journal(onEnd("running"));
  // The stop is that of the commit the stand started from.
  writeFileSync(join(root, "stop"), "exit 0");
  await cancel();
  assert.match(records.get(NOTICE), /did not stop[^]*worktrees remain reserved/);
  assert.equal(readFileSync(join(dir, "stand-p-m1", "1-2", "stack-down.out"), "utf8"), "down\ndown\n");
  for (const [steps, version] of [[onEnd("completed")], [[], 1]]) {
    journal(steps, version);
    await assert.rejects(goOn(), /did not stop/);
    await assert.rejects(claim(root, { id: "other" }).run(), /still belongs to a stand of run owner/);
    assert.ok(records.has(KEY));
  }
});

// Cleanup can fail during snapshot creation, during the stop and the notice together, or just during the notice.
for (const fault of ["snapshot", "stop", "notice"]) {
  test(`a cancel that fails at the ${fault} leaves its stand to recovery, which stops it and frees the checkout for the next run`, async (t) => {
    const { dir, root, journal, cancel } = await cancelled(t);
    const clean = () => writeFileSync(join(dir, "clean"), "");
    const neighbour = "stands/owner-other/p-m1";
    records.set(neighbour, records.get(KEY));
    if (fault === "notice") clean();
    journal(onEnd("running"));
    if (fault === "snapshot") {
      renameSync(root, `${root}-offline`);
      await cancel();
      assert.match(records.get(NOTICE), /could not run: The folder \S+ is gone\n[^]*worktrees remain reserved/);
      renameSync(`${root}-offline`, root);
    } else {
      T3.store.entry = (key, schema) => key === NOTICE ? { set: () => Effect.fail(new Error("Cannot save notice")) } : entry(key, schema);
      for (let n = 0; n < (fault === "stop" ? 4 : 1); n++) await assert.rejects(cancel(), /Cannot save notice/);
      T3.store.entry = entry;
    }
    journal(onEnd("failed"));
    if (fault !== "notice") {
      await assert.rejects(goOn(), /did not stop/);
      await assert.rejects(claim(root, { id: "next" }).run(), /still belongs to a stand/);
      clean();
    }
    await goOn();
    assert.ok(!records.has(KEY));
    assert.ok(records.has(neighbour));
    await claim(root, { id: "next" }).run();
    await cancel();
    assert.deepEqual(records.get(`worktrees${root}`), ["next"]);
  });
}
