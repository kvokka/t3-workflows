// A session that only reads: it works in a copy of the commit it is about, its client refuses what could change anything,
// and the copy goes with the session or with the run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { keepSettings } from "../support/records.mjs";
import { sandbox } from "../support/repos.mjs";
import { commands, git, records, refused, replay } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("reading");
after(cleanup);
const { attempt } = await import("../../workflows/src/sessions/brief.mjs");
const { inputFile } = await import("../../workflows/src/engine/files.mjs");
const { versions } = await import("../../workflows/src/engine/versions.mjs");
const { withDetached } = await import("../../workflows/src/git/snapshot.mjs");
const { finishWork, settled } = await import("../../workflows/src/runs/runs.mjs");
const { openCopy } = await import("../../workflows/src/sessions/reading.mjs");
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

// The copy of the session `review` of the run `id`, before the session starts.
const opened = (id, { path, commit }) => replay().run(openCopy(id, "review", { client: "claude" }, { repo: path, commit }));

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

test("a review that Engineering Principles would refuse leaves no copy behind", async (t) => {
  t.after(() => { commands.on = null; });
  commands.on = (file) => file === "claude" ? [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }]
    : file === "python3" ? refused("Expected a nonempty list of tags in guide.md") : undefined;
  const shop = project();
  const result = await review(replay(), "refused", shop, () => assert.fail("the review started"));
  assert.match(result.reason, /^the agent could not be started: .*Expected a nonempty list of tags in guide\.md$/);
  assert.deepEqual(trees(shop.path), [`worktree ${shop.path}`]);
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

test("a cancelled run keeps what a session reads until that session and its helpers have stopped, and a retry then removes it", async (t) => {
  t.after(() => {
    commands.runs = {};
    delete commands.threads.reader;
  });
  const shop = project();
  let step = { name: "review", kind: "agent", threadId: "reader" };
  commands.runs = { cut: () => ({ run: { runId: "cut", workflow: "review-loop", status: "cancelled", version: 1 }, steps: [step] }) };
  const copy = await opened("cut", shop);
  const brief = await inputFile("cut", "Review it.").run();
  const there = () => [copy, brief].map((path) => existsSync(path));
  const end = () => finishWork({ id: "cut", outcome: "cancelled" }).run();
  // First the session itself is at work, then a helper it left behind.
  step = { ...step, status: "running" };
  await assert.rejects(end(), /Agents still running/);
  assert.deepEqual(there(), [true, true]);
  step = { ...step, status: "completed" };
  commands.threads.reader = { threadId: "reader", status: "completed", activeRunId: null, pendingBackgroundTasks: [{ taskId: "helper" }] };
  await assert.rejects(end(), /Agent stop unconfirmed.*reader/);
  assert.deepEqual([...there(), trees(shop.path).length], [true, true, 2]);
  delete commands.threads.reader.pendingBackgroundTasks;
  await end();
  assert.deepEqual([...there(), trees(shop.path).length], [false, false, 1]);
});

test("the next run on the checkout removes what a cancelled one left, whose end had given up while a session was at work", async (t) => {
  t.after(() => {
    commands.runs = {};
    records.clear();
  });
  const shop = project();
  const copy = await opened("given-up", shop);
  const steps = [{ name: "review", kind: "agent", threadId: "reader", status: "running" }, { name: "onEnd", status: "failed", attempts: 4 }];
  commands.runs = { "given-up": () => ({ run: { runId: "given-up", workflow: "review-loop", status: "cancelled", version: 1 }, steps }) };
  await assert.rejects(finishWork({ id: "given-up", outcome: "cancelled" }).run(), /Agents still running/);
  assert.ok(existsSync(copy));
  steps[0].status = "completed";
  keepSettings("given-up");
  await settled("given-up").run();
  assert.deepEqual([existsSync(copy), trees(shop.path).length, records.has("run-settings/given-up")], [false, 1, false]);
});

test("the end of a later run removes what a cancelled one left, or one that T3 retired, once its sessions and its loops have ended", async (t) => {
  t.after(() => {
    commands.runs = {};
    records.clear();
    T3.runs = undefined;
    for (const name of ["notes.txt", "unknown"]) rmSync(join(process.env.HOME, ".t3/workflow-files", name), { recursive: true });
  });
  const shop = project();
  const scratch = (id) => join(process.env.HOME, ".t3/workflow-files", id, "scratch");
  const next = async () => {
    for (const id of ["gave-up", "retired"]) if (existsSync(scratch(id))) utimesSync(scratch(id), 0, 0);
    await finishWork({ id: "later", outcome: "completed" }).run();
  };
  const session = { name: "review", kind: "agent", threadId: "reader", status: "running" };
  const end = { name: "onEnd", status: "failed", attempts: 3 };
  const shown = (runId, version, steps) => () => ({ run: { runId, workflow: "epic", status: "cancelled", endedAt: "then", version }, steps });
  commands.runs = { "gave-up": shown("gave-up", versions.epic, [session, end]), retired: shown("retired", 1, [{ ...session, status: "completed" }]) };
  // Somebody keeps a note among the folders of the runs, and one run is unknown to T3.
  writeFileSync(join(process.env.HOME, ".t3/workflow-files/notes.txt"), "mine");
  mkdirSync(scratch("unknown"), { recursive: true });
  utimesSync(scratch("unknown"), 0, 0);
  commands.runs = { ...commands.runs, unknown: () => refused("no such run") };
  const left = await opened("gave-up", shop);
  // Its session is at work, and then T3 still has an attempt of its end to make.
  await next();
  session.status = "completed";
  await next();
  assert.ok(existsSync(left));
  end.attempts = 4;
  await next();
  assert.deepEqual([existsSync(left), trees(shop.path).length], [false, 1]);
  // T3 never ends a run whose version it no longer has, and a loop of that epic still reads its files.
  const old = await opened("retired", shop);
  records.set("children/review-loop/retired/build", { parent: "retired", workflow: "review-loop", key: "retired/build", id: "loop" });
  const loops = [{ id: "loop", workflow: "review-loop", key: "retired/build", endedAt: null }];
  T3.runs = () => Effect.succeed(loops);
  await next();
  assert.ok(existsSync(old));
  loops[0].endedAt = "then";
  await next();
  assert.deepEqual([existsSync(old), trees(shop.path).length], [false, 1]);
});

test("a claim leaves the settings of a cancelled run to the attempts its end still has", async (t) => {
  t.after(() => {
    commands.runs = {};
    records.clear();
  });
  const end = { name: "onEnd", status: "failed", attempts: 1 };
  commands.runs = { retried: { run: { runId: "retried", workflow: "epic", status: "cancelled", version: 1 }, steps: [end] } };
  records.set("cancellation/retried", "idle");
  keepSettings("retried", "/keys/ours");
  await settled("retried").run();
  assert.ok(records.has("run-settings/retried"));
  end.attempts = 4;
  await settled("retried").run();
  assert.ok(!records.has("run-settings/retried"));
});

test("the end of a run leaves what others put at the place of a copy, and removes its own files beside it", async (t) => {
  const shop = project();
  const copy = await opened("shared", shop);
  const brief = await inputFile("shared", "Review it.").run();
  git(shop.path, "worktree", "unlock", copy);
  git(shop.path, "worktree", "remove", "--force", copy);
  git(shop.path, "worktree", "add", "-qb", "owner", copy);
  writeFileSync(join(copy, "notes"), "editing");
  const said = t.mock.method(console, "warn", () => {});
  await finishWork({ id: "shared", outcome: "completed" }).run();
  assert.deepEqual([readFileSync(join(copy, "notes"), "utf8"), existsSync(brief), trees(shop.path).length], ["editing", false, 2]);
  assert.match(said.mock.calls[0].arguments[0], /workflow run shared left what it did not make: .*review$/);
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
