// The checkout of a session that writes, from the end of that session on: what it left there and what came later. A run can
// stop between the two, for a pause or with the server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { sandbox } from "../support/repos.mjs";
import { commands, git, NO_CONSENT, records, refused, replay } from "../support/runtime.mjs";

const { repo, cleanup } = sandbox("left");
after(cleanup);
const { beginExecution, endExecution, startedSessions } = await import("../../workflows/src/engine/executions.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { attempt } = await import("../../workflows/src/sessions/brief.mjs");
let parts = 0;

// The log of Git has whole seconds. So the project and the work of a session get times of their own, minutes before its end.
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const dated = (project, date, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args],
  { cwd: project, encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: date } }).trim();
const work = ({ project }, date = ago(1)) => dated(project, date, "commit", "--allow-empty", "-qm", "feat: work");
const rebase = ({ project }) => git(project, "-c", "sequence.editor=sed -i 1s/pick/edit/", "rebase", "-qi", "HEAD~1");
// A folder of a person from before, outside of the checkout.
const folder = ({ project }) => {
  mkdirSync(`${project}-theirs`);
  writeFileSync(join(`${project}-theirs`, "app"), "theirs");
  return `${project}-theirs`;
};
// A run whose body begins again over its journal, as after a pause. `restart`: in a new process of the server.
// `linked`: in a linked worktree of the repository `main`. `reftable`: Git keeps the branches and its logs in tables.
const paused = (name, { linked, reftable, ...options } = {}) => {
  process.env.GIT_COMMITTER_DATE = ago(2);
  const main = repo(name, options);
  if (reftable) execFileSync("sh", ["-ec", "rm -rf .git; git init -q --ref-format=reftable -b main; git add .; git commit --allow-empty -qm 'test: start'"], { cwd: main });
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
  return { main, project, history, checkout, pass, file: join(project, "personal") };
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
    await assert.rejects(pass({ restart }), /Expected a clean main in .*with 1 uncommitted paths.*Move your work away/);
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
// `at`: the program that the run asks as T3 stops, `git` for the checkout or `t3` for the thread before that.
const stopped = async (scene, { result, commit = work, at = "git" } = {}) => {
  const { project, history, pass } = scene;
  let started = 0;
  T3.agent = history.agent(() => {
    started++;
    // Nothing that the session says of a time counts against it.
    writeFileSync(join(project, "work"), "of the session");
    utimesSync(join(project, "work"), new Date("2040-01-01"), new Date("2040-01-01"));
    commit(scene);
    over();
    commands.on = (command, args) => command === at && ["--porcelain=v2", "thread"].some((arg) => args.includes(arg)) ? refused("the server stopped") : undefined;
    return result ?? { outcome: "done", value: "done", thread: { threadId: "writer" } };
  });
  await assert.rejects(pass(), at === "git" ? /the server stopped/ : /Agent stop unconfirmed/);
  commands.on = null;
  await setTimeout(20);
  return { left: git(project, "rev-parse", "HEAD"), again: async (restart) => { const { left } = await pass({ restart }); assert.equal(started, 1); return left; } };
};
// What a person does whom the error tells that all of it belongs to the run. Nothing but `true` says so.
const accept = async (again) => {
  const said = await again(true).then(assert.fail, ({ message }) => message);
  const [, key, value] = /first run t3 workflow store set '(accepted\/[^']+)' (true)$/.exec(said) ?? assert.fail(said);
  for (const other of NO_CONSENT) {
    records.set(key, other);
    await assert.rejects(again(true), ({ message }) => message === said, JSON.stringify(other));
  }
  records.set(key, JSON.parse(value));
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
    // A move keeps the time of each file in a folder, and Git's index alone knows of the last one.
    ["moved", (scene) => renameSync(folder(scene), join(scene.project, "personal")), ({ project }) => rmSync(join(project, "personal"), { recursive: true })],
    ["swapped", (scene) => { rmSync(join(scene.project, "conf"), { recursive: true }); renameSync(folder(scene), join(scene.project, "conf")); }],
    ["renamed", ({ project }) => git(project, "mv", "conf", "lib")],
    ["unlisted", ({ project }) => git(project, "rm", "-q", "--cached", "kept")],
    ["commit", ({ project }) => mine(project), back],
    ["commit, failed", ({ project }) => mine(project), back, cut],
    ["packed commit", ({ project }) => { mine(project); pack(project); }, back],
    // The commit is as old as the session's, and Git makes no object for the move.
    ["merge", ({ project }) => merge(project), back],
    ["packed merge", ({ project }) => { merge(project); pack(project); }, back],
    ["reftable commit", ({ project }) => mine(project), back],
    ["reftable, cut in a rebase", ({ project }) => mine(project), back, { ...cut, during: rebase }],
    ["other branch", ({ project }) => { git(project, "switch", "-qc", "mine"); mine(project); }, ({ project }) => git(project, "switch", "-q", "main")],
  ]) {
    const scene = paused(`late-${kind.replace(/\W+/g, "-")}`, { files: { kept: "x", "conf/app": "x" }, reftable: kind.startsWith("reftable") });
    const { project } = scene;
    const { during, ...ending } = result ?? {};
    const { left, again } = await stopped(scene, { ...(result && { result: ending }), commit: () => {
      work(scene);
      git(project, "branch", "other", git(project, "commit-tree", "-p", "HEAD", "-m", "docs: other", "HEAD^{tree}"));
      during?.(scene);
    } });
    const branch = during ? "(detached)" : "main";
    change(scene);
    const now = git(project, "rev-parse", "HEAD");
    const found = now === left ? "(?:kept|personal|conf/app|lib/app|personal/app) in \\S+ is newer" : `HEAD in \\S+ stood at ${left} then, and at ${now} since`;
    for (const restart of [true, false])
      await assert.rejects(again(restart), new RegExp(`The session coder-1 ended at \\S+, and ${found}.*Move your work away`), kind);
    // Some changes have no way back that a file system would show. A person can say so, and it counts for this state alone.
    if (undo) undo(scene);
    else {
      await accept(again);
      writeFileSync(join(project, "more"), "notes");
      await assert.rejects(again(true), /Move your work away/, kind);
      rmSync(join(project, "more"));
    }
    const seen = await again(true);
    assert.deepEqual([seen.head, seen.branch, seen.dirty], [left, branch, Number(git(project, "status", "--porcelain", "--no-renames", "-uall").split("\n").length)], kind);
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
    await assert.rejects(again(true), new RegExp(`The session coder-1 ended at \\S+, and Git does not show where HEAD in \\S+ stood then\\. It is at ${now} now.*Move your work away`), kind);
    await accept(again);
    assert.equal((await again(true)).head, now, kind);
  }
  for (const [kind, commit, meanwhile] of [
    ["quiet", undefined, () => {}], ["quiet-foreign-date", foreign, () => {}],
    // Git can pack a repository by itself, with the branch of the session or right after it.
    ["packed", undefined, ({ project }) => git(project, "gc", "--quiet")],
    ["packed-before", ({ project }) => { foreign({ project }); git(project, "gc", "--quiet"); }, () => {}],
    ["cut-in-a-rebase", (scene) => { work(scene); rebase(scene); }, () => {}],
    ["nothing-without-a-log", ({ project }) => { git(project, "config", "core.logAllRefUpdates", "false"); rmSync(join(project, ".git/logs"), { recursive: true }); }, ({ project }) => git(project, "gc", "--quiet")],
    ["file-named-HEAD", (scene) => { writeFileSync(join(scene.project, "HEAD"), "x"); git(scene.project, "add", "HEAD"); work(scene); }, ({ project }) => git(project, "gc", "--quiet")],
    ["reftable", undefined, ({ project }) => git(project, "branch", "mine")],
  ]) {
    const scene = paused(`sure-${kind}`, { reftable: kind === "reftable" });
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

test("a change inside another repository is a change of the checkout, for the end of a session and for the state it left", async (t) => {
  t.after(() => { commands.on = null; delete commands.threads.writer; });
  // One that nobody added, which Git lists as a folder.
  const nested = paused("nested");
  const { again } = await stopped(nested, { commit: ({ project }) => {
    git(project, "init", "-q", "inner");
    writeFileSync(join(project, "inner/deep"), "of the session");
  } });
  writeFileSync(join(nested.project, "inner/deep"), "mine");
  await assert.rejects(again(true), /inner\/ in \S+ is newer/);
  const before = await tree(nested.project).run();
  writeFileSync(join(nested.project, "inner/deep"), "again");
  assert.notDeepEqual(await tree(nested.project).run(), before);
  for (const change of [(part) => writeFileSync(join(part, "deep"), "mine"), (part) => git(part, "commit", "--allow-empty", "-qm", "docs: mine")]) {
    const scene = paused(`outer-${++parts}`);
    git(scene.project, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo(`part-${parts}`, { files: { deep: "x" } }), "part");
    dated(scene.project, ago(1.5), "commit", "-qm", "feat: add a part");
    scene.checkout.at = await tree(scene.project).run();
    const { again } = await stopped(scene);
    change(join(scene.project, "part"));
    await assert.rejects(again(true), /part in \S+ is newer/);
    const seen = await tree(scene.project).run();
    writeFileSync(join(scene.project, "part/deep"), "again");
    assert.notDeepEqual(await tree(scene.project).run(), seen);
  }
});

test("T3 holds a run that another step has paused, so a session can end long before the run hears of it", async (t) => {
  t.after(() => { delete commands.threads.writer; });
  const { history, pass, project } = paused("held");
  let left;
  T3.agent = history.agent(async () => {
    left = work({ project });
    over();
    await setTimeout(20);
    git(project, "commit", "--allow-empty", "-qm", "docs: mine");
    return { outcome: "done", value: "done", thread: { threadId: "writer" } };
  });
  await assert.rejects(pass(), new RegExp(`HEAD in \\S+ stood at ${left ?? "\\w+"} then, and at \\w+ since`));
});

test("a session ends with its own work, also when T3 gives its thread a later time for a new title or a pin, however recent that is", async (t) => {
  t.after(() => { commands.on = null; delete commands.threads.writer; });
  for (const [n, age] of [5001, 5000, 4999, 0].entries()) {
    const scene = paused(`pinned-${n}`);
    const { again, left } = await stopped(scene, { at: "t3" });
    scene.history.ended.set("coder-1", commands.threads.writer.updatedAt);
    const pin = () => { commands.threads.writer.updatedAt = new Date(Date.now() - age).toISOString(); };
    // Nobody has touched the checkout yet, so the pin alone says nothing.
    const { journal } = scene.history;
    const before = new Map(journal);
    pin();
    assert.equal((await again(true)).head, left, `${age}`);
    journal.clear();
    for (const entry of before) journal.set(...entry);
    records.delete(`left/pinned-${n}-run/coder-1`); // as if nobody had looked
    git(scene.project, "commit", "--allow-empty", "-qm", "docs: mine");
    await setTimeout(20);
    pin();
    await assert.rejects(again(true), new RegExp(`HEAD in \\S+ stood at ${left} then`), `${age}`);
  }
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

test("a session whose end nobody could see at first gives the next attempt its own work, and nothing that came later", async (t) => {
  t.after(() => { commands.on = null; delete commands.threads.writer; });
  const { persist } = await import("../../workflows/src/sessions/persist.mjs");
  T3.ask = () => Effect.succeed({ value: { choice: "again" } });
  // T3 can't show the thread at first, or it still has work in the background.
  for (const [n, [unseen, theirs]] of [[0, 1], [0, 0], [1, 1], [1, 0]].entries()) {
    const { history, checkout, file, project } = paused(`unseen-${n}`);
    const shown = { threadId: "writer", activeRunId: null, updatedAt: "" };
    let looks = 0, started = 0;
    commands.threads.writer = () => {
      if (++looks > (unseen ? 1 : 3)) return { ...shown, status: "failed" }; // a look goes out three times
      return unseen ? { ...shown, status: "waiting", pendingBackgroundTasks: [{ taskId: "saving" }] } : refused("HTTP 503");
    };
    T3.agent = history.agent(() => {
      // The next attempt never starts, and the one after that does.
      if (started++) return started === 2 ? { outcome: "failed", reason: "the agent could not be started: no sign-in" } : { outcome: "done", value: "done", thread: { threadId: "third" } };
      writeFileSync(join(project, "work"), "of the session");
      shown.updatedAt = new Date(Date.now() - 4999).toISOString();
      return { outcome: "failed", reason: "the agent's turn was cut short: the server went away", thread: { threadId: "writer" } };
    });
    const going = history.run(persist("coder-1", (name, more, thread, since) => Effect.andThen(Effect.promise(async () => {
      await setTimeout(20);
      if (theirs && since) writeFileSync(file, "notes");
    }), attempt(`unseen-${n}-run`, name, { client: "codex", preset: "coder", brief: `Paint it.${more}`, checkout: { ...checkout, since } })), { runId: `unseen-${n}-run`, cwd: project, where: "", who: "" }));
    if (theirs) await assert.rejects(going, /The session coder-1 ended at \S+, and personal in \S+ is newer/, `${n}`);
    else assert.equal((await going).left.dirty, 1, `${n}`);
    assert.equal(started, theirs ? 1 : 3, `${n}`);
  }
});

test("the correction of a commit began at that commit, so a way back to the one before needs the word of a person where Git keeps no log", async (t) => {
  t.after(() => { commands.on = null; delete commands.threads.writer; });
  const { project, history, checkout } = paused("mended");
  git(project, "config", "core.logAllRefUpdates", "false");
  rmSync(join(project, ".git/logs"), { recursive: true });
  const page = join(project, "broken");
  const next = [{ client: "codex", instance: "codex", preset: "coder" }];
  let down = false;
  commands.on = (file, args) => file === "claude" ? [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }]
    : file === "python3" ? (existsSync(page) ? refused("Expected a nonempty list of tags in broken") : { interfaceVersion: 1, split: [] })
    : down && args.includes("thread") ? refused("the server stopped") : undefined;
  T3.agent = history.agent((name) => {
    const mending = name.endsWith("laws-fix");
    if (mending) rmSync(page);
    else writeFileSync(page, "");
    git(project, "add", "-A");
    git(project, "commit", "-qm", mending ? "docs: mend" : "docs: add a page");
    down = mending;
    over();
    return { outcome: "done", value: "done", thread: { threadId: "writer" } };
  });
  const pass = () => history.run(attempt("mended-run", "coder-1", { client: "codex", preset: "coder", brief: "Paint it.", checkout, next }));
  await assert.rejects(pass(), /Agent stop unconfirmed/);
  down = false;
  await setTimeout(20);
  git(project, "reset", "-q", "--hard", checkout.at.head);
  await assert.rejects(pass(), /The session coder-1\/laws-fix ended at \S+, and Git does not show where HEAD in \S+ stood then/);
});

test("a commit in a worktree beside the session belongs to it until its end, and to nobody after that", async (t) => {
  t.after(() => { commands.on = null; delete commands.threads.writer; });
  const scene = (name) => {
    process.env.GIT_COMMITTER_DATE = ago(2);
    const beside = repo(`${name}-member`);
    const at = paused(name);
    at.checkout.at.beside = { [beside]: { branch: "main", head: git(beside, "rev-parse", "HEAD"), dirty: 0 } };
    return { at, beside };
  };
  const quiet = scene("beside-own");
  const own = await stopped(quiet.at, { commit: (at) => (work(at), work({ project: quiet.beside }), git(quiet.beside, "switch", "-qc", "side")) });
  assert.deepEqual((await own.again()).beside, { [quiet.beside]: { branch: "side", head: git(quiet.beside, "rev-parse", "HEAD"), dirty: 0 } });
  const late = scene("beside-late");
  const { again } = await stopped(late.at);
  const before = git(late.beside, "rev-parse", "HEAD");
  git(late.beside, "commit", "--allow-empty", "-qm", "docs: mine");
  const head = git(late.beside, "rev-parse", "HEAD");
  await assert.rejects(again(), ({ message }) => message.includes(`HEAD in ${late.beside} stood at ${before} then, and at ${head} since`) && message.includes("resume beside-late-run"));
  await accept(again);
  assert.equal((await again()).beside[late.beside].head, head);
  // The same for a file and for another branch at the same commit.
  for (const [name, change, undo, why] of [
    ["file", (path) => writeFileSync(join(path, "personal"), "mine"), (path) => rmSync(join(path, "personal")), /personal in \S+-member is newer/],
    ["place", (path) => renameSync(path, `${path}.away`), (path) => renameSync(`${path}.away`, path), /Missing worktree \S+-member\. Put it back there, then run t3 workflow resume beside-place-run$/],
    ["branch", (path) => git(path, "switch", "-qc", "personal"), (path) => git(path, "switch", "-q", "main"), /-member can have gone from main to personal since/],
  ]) {
    const other = scene(`beside-${name}`);
    const { again: next } = await stopped(other.at);
    change(other.beside);
    await assert.rejects(next(true), why);
    undo(other.beside);
    assert.deepEqual((await next(true)).beside[other.beside], other.at.checkout.at.beside[other.beside]);
  }
});

test("a draft that somebody deletes before the run can confirm the end of a failed session blocks the next attempt", async (t) => {
  t.after(() => { delete commands.threads.writer; });
  const { persist } = await import("../../workflows/src/sessions/persist.mjs");
  // The draft is there from before the first attempt, or comes from it, and nobody can confirm the end of the last one at first.
  for (const attempts of [1, 2]) {
    const id = `draft-${attempts}`;
    const { history, checkout, file, project } = paused(id);
    if (attempts === 1) {
      writeFileSync(file, "draft");
      checkout.at = await tree(project).run();
    }
    let looks = 0, started = 0, updatedAt;
    commands.threads.writer = () => started === attempts && ++looks <= 3 ? refused("HTTP 503") : { threadId: "writer", activeRunId: null, status: "failed", updatedAt };
    T3.agent = history.agent(() => {
      if (++started > attempts) return { outcome: "done", value: "done", thread: { threadId: "next" } };
      writeFileSync(file, "draft");
      updatedAt = new Date(Date.now() - 4999).toISOString();
      return { outcome: "failed", reason: "the agent's turn was cut short: the server went away", thread: { threadId: "writer" } };
    });
    T3.ask = () => Effect.succeed({ value: { choice: "again" } });
    const going = history.run(persist("coder-1", (name, more, thread, since) => Effect.andThen(Effect.promise(async () => {
      if (started !== attempts) return;
      await setTimeout(20); // the clock of a file system ticks every few milliseconds
      rmSync(file);
    }), attempt(`${id}-run`, name, { client: "codex", preset: "coder", brief: "Paint it.", checkout: { ...checkout, since } })),
    { runId: `${id}-run`, cwd: project, where: "", who: "" }));
    await assert.rejects(going, /gone or changed/, id);
    assert.equal(started, attempts);
  }
});
