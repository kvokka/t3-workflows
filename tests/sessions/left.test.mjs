// The checkout of a session that writes, from the end of that session on: what it left there and what came later. A run can
// stop between the two, for a pause or with the server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { sandbox } from "../support/repos.mjs";
import { commands, git, refused, replay } from "../support/runtime.mjs";

const { repo, cleanup } = sandbox("left");
after(cleanup);
const { beginExecution, endExecution, startedSessions } = await import("../../workflows/src/engine/executions.mjs");
const { attempt } = await import("../../workflows/src/sessions/brief.mjs");

// The log of Git has whole seconds. So the project and the work of a session get times of their own, minutes before its end.
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const dated = (project, date, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args],
  { cwd: project, encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: date } }).trim();
const work = ({ project }, date = ago(1)) => dated(project, date, "commit", "--allow-empty", "-qm", "feat: work");
// A run whose body begins again over its journal, as after a pause. `restart`: in a new process of the server.
// `linked`: in a linked worktree of the repository `main`.
const paused = (name, { linked, ...options } = {}) => {
  process.env.GIT_COMMITTER_DATE = ago(2);
  const main = repo(name, options);
  const project = linked ? `${main}-linked` : main;
  if (linked) git(main, "worktree", "add", "-qb", "topic", project);
  delete process.env.GIT_COMMITTER_DATE;
  const id = `${name}-run`;
  const history = replay();
  const checkout = { project, worktree: project, branch: linked ? "topic" : "main", at: { head: git(project, "rev-parse", "HEAD"), dirty: 0 } };
  const pass = ({ restart } = {}) => {
    if (restart) endExecution(id);
    return history.run(Effect.gen(function* () {
      const execution = beginExecution(id);
      if (!execution.again && history.journal.size) for (const started of yield* startedSessions(id)) execution.begun.add(started);
      return yield* attempt(id, "coder-1", { client: "codex", preset: "coder", brief: "Paint it.", checkout });
    }));
  };
  return { main, project, history, pass, file: join(project, "personal") };
};

test("a pause or a restart between the look at a checkout and the start of its session leads to another look, and one after the start to none", async () => {
  for (const restart of [false, true]) {
    const { history, pass, file } = paused(`stopped-${restart}`);
    // T3 stops before it has started the session.
    T3.agent = { try: () => Effect.fail(new Error("the server stopped")) };
    await assert.rejects(pass(), /the server stopped/);
    writeFileSync(file, "notes");
    let started = 0;
    const during = (then) => { T3.agent = history.agent(() => { started++; return then(); }); };
    during(() => assert.fail("a session started"));
    await assert.rejects(pass({ restart }), /Expected a clean main in .*with 1 uncommitted paths.*Move that away/);
    rmSync(file);
    // Now it starts, and T3 stops while it works.
    during(() => { writeFileSync(file, "of the session"); throw new Error("the server stopped"); });
    await assert.rejects(pass({ restart }), /the server stopped/);
    during(() => ({ outcome: "done", value: "done", thread: { threadId: "writer" } }));
    assert.equal((await pass({ restart })).left.dirty, 1);
    assert.equal(started, 2);
  }
});

// The thread `writer` did something last at such a time that whatever changes from now on is newer than its work.
const over = () => { commands.threads.writer = { threadId: "writer", status: "completed", activeRunId: null, updatedAt: new Date(Date.now() - 4999).toISOString() }; };

// The session `coder-1` commits and leaves the file `work`, and T3 stops before the run has seen that. `commit` makes the commit.
const stopped = async (scene, { result, commit = work } = {}) => {
  const { project, history, pass } = scene;
  let started = 0;
  T3.agent = history.agent(() => {
    started++;
    // Nothing that the session says of a time counts against it.
    writeFileSync(join(project, "work"), "of the session");
    utimesSync(join(project, "work"), new Date("2040-01-01"), new Date("2040-01-01"));
    commit(scene);
    over();
    commands.on = (command, args) => command === "git" && args.includes("--porcelain=v2") ? refused("the server stopped") : undefined;
    return result ?? { outcome: "done", value: "done", thread: { threadId: "writer" } };
  });
  await assert.rejects(pass(), /the server stopped/);
  commands.on = null;
  await setTimeout(20);
  return { left: git(project, "rev-parse", "HEAD"), again: async (restart) => { const { left } = await pass({ restart }); assert.equal(started, 1); return left; } };
};

test("what changes after the thread of a session did something last belongs to nobody, also once a pause or a restart lies in between, and the session's own work goes on", async (t) => {
  t.after(() => { commands.on = null; delete commands.threads.writer; });
  const cut = { outcome: "failed", reason: "the agent timed out", thread: { threadId: "writer" } };
  const old = new Date("2020-01-01");
  const mine = (project) => git(project, "commit", "--allow-empty", "-qm", "docs: mine");
  const back = ({ project }) => git(project, "reset", "-q", "--soft", "HEAD@{1}");
  const merge = (project) => git(project, "merge", "-q", "--ff-only", "other");
  const pack = (project) => git(project, "gc", "--quiet");
  for (const [kind, change, undo, result] of [
    ["file", ({ file }) => writeFileSync(file, "notes"), ({ file }) => rmSync(file)],
    ["failed", ({ file }) => writeFileSync(file, "notes"), ({ file }) => rmSync(file), cut],
    // An archive keeps the time of a file.
    ["restored", ({ file }) => { writeFileSync(file, "notes"); utimesSync(file, old, old); }, ({ file }) => rmSync(file)],
    ["deleted", ({ project }) => rmSync(join(project, "kept"))],
    ["commit", ({ project }) => mine(project), back],
    ["commit, failed", ({ project }) => mine(project), back, cut],
    ["packed commit", ({ project }) => { mine(project); pack(project); }, back],
    // The commit is as old as the session's, and Git makes no object for the move.
    ["merge", ({ project }) => merge(project), back],
    ["packed merge", ({ project }) => { merge(project); pack(project); }, back],
    ["other branch", ({ project }) => { git(project, "switch", "-qc", "mine"); mine(project); }, ({ project }) => git(project, "switch", "-q", "main")],
  ]) {
    const scene = paused(`late-${kind.replace(/\W+/g, "-")}`, { files: { kept: "x" } });
    const { project } = scene;
    const { left, again } = await stopped(scene, { result, commit: () => {
      work(scene);
      git(project, "branch", "other", git(project, "commit-tree", "-p", "HEAD", "-m", "docs: other", "HEAD^{tree}"));
    } });
    change(scene);
    const now = git(project, "rev-parse", "HEAD");
    const found = now === left ? `${kind === "deleted" ? "kept" : "personal"} in \\S+ is newer` : `HEAD in \\S+ stood at ${left} then, and at ${now} since`;
    for (const restart of [true, false])
      await assert.rejects(again(restart), new RegExp(`The session coder-1 ended at \\S+, and ${found}.*Move that away`), kind);
    // A file that comes back is as new as the change.
    if (!undo) continue;
    undo(scene);
    const seen = await again(true);
    assert.deepEqual([seen.head, seen.branch, seen.dirty], [left, "main", 1], kind);
  }
});

test("where Git does not show whether a checkout moved after its session, the run stops, and it never doubts one that nothing touched", async (t) => {
  t.after(() => { commands.on = null; delete commands.threads.writer; });
  const foreign = (scene) => work(scene, "2040-01-01T00:00:00Z");
  const outside = ({ project }) => {
    const other = `${project}-other`;
    git(project, "worktree", "add", "-q", "--detach", other);
    git(other, "commit", "--allow-empty", "-qm", "docs: mine");
    git(other, "update-ref", "refs/heads/main", "HEAD");
  };
  for (const [kind, commit, change] of [
    // A person can give their commit any date, and Git writes that into its log.
    ["dated", undefined, ({ project }) => dated(project, "2020-01-01T00:00:00Z", "commit", "--allow-empty", "-qm", "docs: mine")],
    ["dated-between", undefined, ({ project }) => dated(project, ago(0.5), "commit", "--allow-empty", "-qm", "docs: mine")],
    ["dated-packed", undefined, ({ project }) => { dated(project, "2020-01-01T00:00:00Z", "commit", "--allow-empty", "-qm", "docs: mine"); git(project, "gc", "--quiet"); }],
    ["foreign-date", foreign, ({ project }) => git(project, "commit", "--allow-empty", "-qm", "docs: mine")],
    ["outside", undefined, outside],
    ["no-log", ({ project }) => { work({ project }); git(project, "config", "core.logAllRefUpdates", "false"); rmSync(join(project, ".git/logs"), { recursive: true }); },
      ({ project }) => git(project, "commit", "--allow-empty", "-qm", "docs: mine")],
  ]) {
    const scene = paused(`doubt-${kind}`);
    const { again, left } = await stopped(scene, { ...(commit && { commit }) });
    change(scene);
    const now = git(scene.project, "rev-parse", "HEAD");
    assert.notEqual(now, left);
    await assert.rejects(again(true), new RegExp(`The session coder-1 ended at \\S+, and Git does not show where HEAD in \\S+ stood then\\. It is at ${now} now.*cancel this run and go on in a new one`), kind);
  }
  for (const [kind, commit, meanwhile] of [
    ["quiet", undefined, () => {}], ["quiet-foreign-date", foreign, () => {}],
    // Git can pack a repository by itself, with the branch of the session or right after it.
    ["packed", undefined, ({ project }) => git(project, "gc", "--quiet")],
    ["packed-before", ({ project }) => { foreign({ project }); git(project, "gc", "--quiet"); }, () => {}],
    ["cut-in-a-rebase", ({ project }) => { work({ project }); git(project, "-c", "sequence.editor=sed -i 1s/pick/edit/", "rebase", "-qi", "HEAD~1"); }, () => {}],
  ]) {
    const scene = paused(`sure-${kind}`);
    const { again, left } = await stopped(scene, { ...(commit && { commit }) });
    meanwhile(scene);
    assert.equal((await again(true)).head, left, kind);
  }
  // Another worktree of the repository says nothing of this one, also when Git has no branch checked out here.
  const scene = paused("sure-linked", { linked: true });
  const { again, left } = await stopped(scene, { commit: () => dated(scene.project, ago(1), "switch", "-q", "--detach") });
  git(scene.main, "switch", "-qc", "mine");
  git(scene.main, "commit", "--allow-empty", "-qm", "docs: mine");
  assert.equal((await again(true)).head, left);
});

test("the background work of a session is its own until its thread has nothing at work any more", async (t) => {
  t.after(() => { delete commands.threads.writer; });
  const { history, pass, file } = paused("waited");
  T3.agent = history.agent(() => ({ outcome: "done", value: "done", thread: { threadId: "writer" } }));
  commands.threads.writer = { threadId: "writer", status: "completed", activeRunId: null, pendingBackgroundTasks: [{ taskId: "saving" }] };
  await assert.rejects(pass(), /Agent stop unconfirmed/);
  writeFileSync(join(file, "../work"), "of the background");
  over();
  await setTimeout(20);
  writeFileSync(file, "notes");
  await assert.rejects(pass(), /The session coder-1 ended at \S+, and personal in \S+ is newer/);
  rmSync(file);
  assert.equal((await pass()).left.dirty, 1);
});
