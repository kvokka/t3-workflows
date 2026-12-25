// A session that only reads: it works in a copy of the commit it is about, its client refuses what could change anything,
// and the copy goes with the session or with the run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { commands, git, replay } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("reading");
after(cleanup);
const { attempt } = await import("../../workflows/src/sessions/brief.mjs");
const { withDetached } = await import("../../workflows/src/git/snapshot.mjs");
const { default: loop } = await import("../../workflows/review-loop.mjs");

const head = (path) => git(path, "rev-parse", "HEAD");
const trees = (path) => git(path, "worktree", "list", "--porcelain").match(/^worktree .+$/gm);
// A repository whose checkout moved on after the commit that is reviewed.
let count = 0;
const project = () => {
  const path = repo(`shop-${++count}`, { files: { "a.txt": "reviewed\n", ".claude/settings.json": "{}" } });
  const commit = head(path);
  writeFileSync(join(path, "a.txt"), "later\n");
  git(path, "commit", "-qam", "test: later");
  return { path, commit };
};
// The session `review` of the run `id`; `look(options)` is what happens while it is at work.
const review = (history, id, { path, commit }, look, more = {}) => {
  T3.agent = history.agent((_, options) => look(options) ?? { outcome: "done", value: "fine", thread: { threadId: "reader" } });
  return history.run(attempt(id, "review", { client: "claude", preset: "coder", project: path, reads: { repo: path, commit }, brief: "Review it.", ...more }));
};

test("a review works in a copy of its commit, whatever happens in the checkout, and the copy goes with it", async () => {
  const shop = project();
  let copy;
  const result = await review(replay(), "copy", shop, ({ workspace, brief }) => {
    copy = workspace.worktreePath;
    assert.equal(workspace.type, "existing_worktree");
    assert.deepEqual([head(copy), git(copy, "branch", "--show-current"), readFileSync(join(copy, "a.txt"), "utf8")], [shop.commit, "", "reviewed\n"]);
    assert.ok(brief.startsWith(`[EP: coder]\nYou work in a copy of the commit \`${shop.commit}\``));
    assert.match(brief, /refuses everything else, also to your helpers.*Review it\.$/s);
  });
  assert.equal(result.outcome, "done");
  assert.ok(!existsSync(copy));
  assert.deepEqual(trees(shop.path), [`worktree ${shop.path}`]);
  assert.equal(readFileSync(join(shop.path, "a.txt"), "utf8"), "later\n");
});

test("in the copy Claude Code runs the hook before every tool, in the mode in which it does nothing without a permission", async () => {
  const shop = project();
  await review(replay(), "claude", shop, ({ workspace: { worktreePath: copy }, runtimeMode }) => {
    assert.equal(runtimeMode, "approval-required");
    const { hooks: { PreToolUse: [{ matcher, hooks: [{ command }] }] } } = JSON.parse(readFileSync(join(copy, ".claude/settings.local.json"), "utf8"));
    assert.equal(matcher, "*");
    const decision = (tool_name, tool_input) => JSON.parse(spawnSync("sh", ["-c", command],
      { cwd: copy, input: JSON.stringify({ cwd: "/elsewhere", tool_name, tool_input }), encoding: "utf8" }).stdout).hookSpecificOutput.permissionDecision;
    assert.equal(decision("Bash", { command: `echo x >> ${shop.path}/a.txt` }), "deny");
    assert.equal(decision("Edit", { file_path: join(shop.path, "a.txt") }), "deny");
    assert.equal(decision("Bash", { command: "git diff HEAD~1..HEAD" }), "allow");
  });
});

test("a review counts as done only once its helpers and its background work have ended, and its copy stays until then", async (t) => {
  t.after(() => { delete commands.threads.reader; });
  const shop = project();
  const history = replay();
  let copy;
  commands.threads.reader = { threadId: "reader", status: "completed", activeRunId: null, pendingBackgroundTasks: [{ taskId: "helper" }] };
  const look = ({ workspace }) => { copy = workspace.worktreePath; };
  await assert.rejects(review(history, "late", shop, look), /Agent stop unconfirmed.*reader/);
  assert.ok(existsSync(copy));
  delete commands.threads.reader.pendingBackgroundTasks;
  assert.equal((await review(history, "late", shop, look)).outcome, "done");
  assert.ok(!existsSync(copy));
});

test("the end of a run forgets the copies of the sessions that gave no result, and an interrupted one is made anew", async () => {
  const shop = project();
  const history = replay();
  const failed = () => ({ outcome: "failed", reason: "cut short", thread: { threadId: "reader" } });
  await review(history, "ended", shop, failed);
  assert.equal(trees(shop.path).length, 2);
  // The server stopped while Git was still filling the folder.
  const [, copy] = trees(shop.path).map((line) => line.slice("worktree ".length));
  writeFileSync(join(copy, "half"), "written");
  await review(replay(), "ended", shop, () => {
    assert.ok(!existsSync(join(copy, "half")));
    return failed();
  });
  await loop.onEnd({}, { id: "ended", outcome: "completed" }).run();
  assert.deepEqual(trees(shop.path), [`worktree ${shop.path}`]);
  assert.ok(!existsSync(copy));
});

test("the copy goes also where Git links worktrees by relative paths", async () => {
  const shop = project();
  git(shop.path, "config", "worktree.useRelativePaths", "true");
  let copy;
  await review(replay(), "relative", shop, ({ workspace }) => {
    copy = workspace.worktreePath;
    assert.match(readFileSync(join(copy, ".git"), "utf8"), /^gitdir: \.\./);
  });
  assert.ok(!existsSync(copy));
  assert.deepEqual(trees(shop.path), [`worktree ${shop.path}`]);
});

test("a project whose settings folder is a link gets no file through it", async () => {
  const shop = project();
  const outside = join(dir, "outside");
  mkdirSync(outside);
  git(shop.path, "rm", "-rq", ".claude");
  symlinkSync(outside, join(shop.path, ".claude"));
  git(shop.path, "add", ".claude");
  git(shop.path, "commit", "-qm", "test: link");
  await assert.rejects(review(replay(), "linked", { path: shop.path, commit: head(shop.path) }, () => assert.fail("a session started")), /without symlinks: \.claude/);
  assert.ok(!existsSync(join(outside, "settings.local.json")));
});

test("a look at a commit leaves no worktree behind and runs no hook of the project, also when it fails", async () => {
  const shop = project();
  const hooks = join(shop.path, ".git/hooks");
  writeFileSync(join(hooks, "post-checkout"), `#!/bin/sh\ntouch ${dir}/hook-ran\n`, { mode: 0o755 });
  git(shop.path, "config", "core.hooksPath", hooks);
  assert.equal(await withDetached(shop.path, shop.commit, (path) => readFileSync(join(path, "a.txt"), "utf8")), "reviewed\n");
  await assert.rejects(withDetached(shop.path, shop.commit, () => { throw new Error("refused"); }), /refused/);
  assert.deepEqual(trees(shop.path), [`worktree ${shop.path}`]);
  assert.ok(!existsSync(join(dir, "hook-ran")));
});
