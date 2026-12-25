// The message a session starts with: its header, its length, and the file that stands in for a long one. Also what of
// the history a brief hands on.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { provenTo, sandbox } from "../support/repos.mjs";
import { commands, git, principlesHooks, refused, replay } from "../support/runtime.mjs";

const { dir: home, repo, cleanup } = sandbox("brief");
after(cleanup);
const tmp = process.env.TMPDIR = join(home, "tmp");
mkdirSync(tmp);
const { beginExecution, endExecution, startedSessions } = await import("../../workflows/src/engine/executions.mjs");
const { attempt } = await import("../../workflows/src/sessions/brief.mjs");
const { default: program } = await import("../../workflows/program.mjs");
const { handoff } = await import("../../workflows/src/loop/history.mjs");
const { persist, tooLarge } = await import("../../workflows/src/sessions/persist.mjs");

const MOST = 120_000; // the characters T3 takes in a message
const refs = "/home/me/refs/api.toml";
// What T3 is asked for when a session is started with `options` in a run of its own.
let runs = 0;
const asked = async (options, name = "coder-1") => {
  const calls = [];
  const history = replay();
  T3.agent = history.agent((_, given) => {
    calls.push(given);
    return { outcome: "done", value: "done", thread: { threadId: "writer" } };
  });
  const own = options.preset ? { client: "codex", ...options } : options;
  const result = await history.run(attempt(`run-${++runs}`, name, own)).catch((error) => ({ error: error.message }));
  assert.ok(calls.length < 2);
  return { given: calls[0], result, steps: [...history.journal.keys()] };
};
const fileIn = (brief) => /in `([^`]+)`/.exec(brief)[1];

test("a new session starts with its preset and the revisions it works with, and T3 gets neither as an option", async () => {
  for (const [options, brief] of [
    [{ preset: "coder", refs }, `[EP: coder]\n[EP refs: ${refs}]\nPaint it.`],
    [{ preset: "utility", refs: undefined }, "[EP: utility]\nPaint it."],
  ]) {
    const { given } = await asked({ ...options, brief: "Paint it.", timeout: "1 hour" });
    assert.deepEqual(given, { brief, timeout: "1 hour" });
  }
});

test("a thread that goes on gets the next instruction alone", async () => {
  const thread = { threadId: "writer" };
  assert.deepEqual((await asked({ thread, refs, brief: "Correct it." })).given, { thread, brief: "Correct it." });
});

test("a new session without a preset is refused, and so is a preset for a thread that goes on", async () => {
  for (const options of [{}, { refs }, { thread: { threadId: "writer" }, preset: "coder" }]) {
    const { given, result } = await asked({ ...options, brief: "Paint it." });
    assert.equal(given, undefined);
    assert.match(result.error, /coder-1 needs a preset for a new session or a thread to go on in/);
  }
});

// Revision files lie deep in the data directory of T3, whose place a person chooses.
const deep = `/${"sub/".repeat(500)}api.toml`;
test("a message fits T3's limit whole, its header with the actual path of the revisions included, and one character more goes to a private file", async () => {
  for (const given of [{ preset: "coder", refs }, { preset: "coder", refs: deep }, { preset: "utility" }, { thread: { threadId: "writer" } }]) {
    const header = !given.preset ? "" : `[EP: ${given.preset}]\n${given.refs ? `[EP refs: ${given.refs}]\n` : ""}`;
    for (const [length, whole] of [[MOST - header.length - 1, true], [MOST - header.length, true], [MOST - header.length + 1, false], [500_000, false]]) {
      const brief = "b".repeat(length);
      const { given: { brief: message } } = await asked({ ...given, brief }, "code/task");
      assert.ok(message.length <= MOST, `${header.length} and ${length}: ${message.length}`);
      assert.ok(message.startsWith(header));
      assert.equal(message === header + brief, whole, `${header.length} and ${length}`);
      if (whole) continue;
      const rest = message.slice(header.length);
      assert.match(rest, /^Read the complete instructions and evidence in `/);
      assert.equal(readFileSync(fileIn(rest), "utf8"), brief);
      assert.equal(statSync(fileIn(rest)).mode & 0o777, 0o400);
    }
  }
});

test("a brief that is too long is shortened only if that makes it fit behind its header, else the whole one goes to the session's file", async () => {
  const header = `[EP: coder]\n[EP refs: ${deep}]\n`;
  const long = "log ".repeat(40_000);
  const sent = async (brief, compact) => (await asked({ preset: "coder", refs: deep, brief, compact })).given.brief.slice(header.length);
  assert.equal(await sent("short", () => assert.fail("nothing to shorten")), "short");
  assert.equal(await sent(long, () => "tail"), "tail");
  const edge = "t".repeat(MOST - header.length);
  assert.equal(await sent(long, () => edge), edge);
  for (const still of [`${edge}t`, long.slice(4)]) assert.equal(readFileSync(fileIn(await sent(long, () => still)), "utf8"), long);
});

test("a session counts as done only once its thread is idle, background tasks included", async (t) => {
  t.after(() => { delete commands.threads.writer; });
  const options = { preset: "coder", brief: "Paint it." };
  commands.threads.writer = { threadId: "writer", status: "completed", activeRunId: null, pendingBackgroundTasks: [{ taskId: "saving" }] };
  assert.match((await asked(options)).result.error, /Agent stop unconfirmed.*writer/);
  delete commands.threads.writer.pendingBackgroundTasks;
  const { result, steps } = await asked(options);
  assert.equal(result.outcome, "done");
  assert.deepEqual(steps, ["coder-1/laws", "coder-1", "coder-1/idle"]);
});

// Engineering Principles on this machine, which reads the pages of the checkout `shop`. `turns`: what the sessions do there,
// by name: the value they submit, or how the turn failed. Gives what T3 was asked for, and the result.
const inShop = async (t, shop, turns, options, plugin = () => undefined) => {
  t.after(() => { commands.on = null; });
  commands.on = (file, args) => {
    if (file === "claude") return [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }];
    if (file !== "python3") return;
    assert.deepEqual(args.slice(2), ["--project", shop, "--check-preset", options.preset ?? "coder", "--refs", refs]);
    return plugin() ?? (existsSync(join(shop, "broken")) ? refused("Expected a nonempty list of tags in broken") : { interfaceVersion: 1, split: [] });
  };
  const calls = [];
  const history = replay();
  T3.agent = history.agent((name, given) => {
    calls.push([name, given]);
    const value = turns[name]();
    return value.outcome ? value : { outcome: "done", value, thread: { threadId: "writer" } };
  });
  const result = await history.run(attempt(`run-${++runs}`, "coder-1", { client: "codex", refs, project: "/elsewhere", brief: "Paint it.", timeout: "2 hours",
    workspace: { type: "existing_worktree", worktreePath: shop }, ...options }));
  return { calls, result };
};
// The sessions that can follow a writer, in the profiles they run in.
const next = [{ client: "codex", instance: "codex", preset: "coder" }, { client: "claude", instance: "claudeAgent", preset: "coder" }];
const paint = (shop, broken) => (broken ? writeFileSync(join(shop, "broken"), "") : rmSync(join(shop, "broken"), { force: true }));

test("a session that Engineering Principles would refuse never starts, and the result says what the plugin said", async (t) => {
  const shop = mkdtempSync(join(home, "shop-"));
  paint(shop, true);
  const { calls, result } = await inShop(t, shop, {}, { preset: "coder" });
  assert.deepEqual(calls, []);
  assert.equal(result.outcome, "failed");
  assert.match(result.reason, /^the agent could not be started: .*refuses a session with the preset coder in .*: Expected a nonempty list of tags in broken$/);
});

test("a session that commits what the plugin cannot read is asked once in its own thread to correct it, and its new result counts", async (t) => {
  const shop = mkdtempSync(join(home, "shop-"));
  for (const mended of [true, false]) {
    paint(shop, false);
    const { calls, result } = await inShop(t, shop, {
      "coder-1": () => (paint(shop, true), "first"),
      "coder-1/laws-fix": () => (paint(shop, !mended), "second"),
    }, { preset: "coder", next });
    const [[, first], [, again]] = calls;
    assert.equal(calls.length, 2);
    assert.equal(first.thread, undefined);
    assert.deepEqual([again.thread, again.timeout, again.workspace], [{ threadId: "writer" }, "2 hours", undefined]);
    assert.match(again.brief, /would refuse further sessions in .*Expected a nonempty list of tags in broken.*Correct the cause, commit, and submit/s);
    // Whoever reviewed a commit that stays refused would start at it again, so the writer's attempt is what failed.
    if (mended) assert.deepEqual([result.outcome, result.value], ["done", "second"]);
    else assert.deepEqual([result.outcome, result.value, result.reason.match(/^the agent could not be started: .*: (Expected .*)$/)?.[1]],
      ["failed", undefined, "Expected a nonempty list of tags in broken"]);
    // The thread keeps where it works, so that a later word there is followed by the same question.
    paint(shop, false);
    const later = await inShop(t, shop, { "coder-1": () => (paint(shop, true), "third"), "coder-1/laws-fix": () => (paint(shop, false), "fourth") },
      { client: undefined, refs: undefined, project: undefined, workspace: undefined, thread: result.thread });
    assert.deepEqual([later.calls.map(([name, { thread }]) => [name, thread]), later.result.value],
      [[["coder-1", { threadId: "writer" }], ["coder-1/laws-fix", { threadId: "writer" }]], "fourth"]);
  }
});

test("no session starts in another worktree at the place of its own: not after the checks before it, and not to correct a commit", async (t) => {
  const project = repo("placed");
  const shop = join(home, "o", "placed-topic");
  const place = (branch, maker) => {
    git(project, "worktree", "add", "-qB", branch, shop);
    if (maker) provenTo(shop, maker);
  };
  const replace = () => { git(project, "worktree", "remove", "--force", shop); place("personal"); };
  const checkout = { project, worktree: shop, branch: "epic/x", creator: "epic/x-whole", at: { head: git(project, "rev-parse", "HEAD"), dirty: 0 } };
  const options = { preset: "coder", next, checkout };
  place("epic/x", "epic/x-whole");
  let started = [];
  const turns = (after) => ({ "coder-1": () => { started.push("coder-1"); after(); return "first"; }, "coder-1/laws-fix": () => { started.push("fix"); return "second"; } });
  let looks = 0;
  // Somebody replaces it while the plugin is asked before the session, then after its commit.
  await assert.rejects(inShop(t, shop, turns(() => {}), options, () => { if (!looks++) replace(); }), /was not created by epic\/x-whole/);
  assert.deepEqual([started, git(shop, "branch", "--show-current")], [[], "personal"]);
  git(project, "worktree", "remove", "--force", shop);
  place("epic/x", "epic/x-whole");
  looks = 0;
  await assert.rejects(inShop(t, shop, turns(() => { looks = 1; }), options, () => {
    if (!looks) return;
    if (looks++ === 1) replace();
    return refused("Expected a nonempty list of tags");
  }), /was not created by epic\/x-whole/);
  assert.deepEqual([started, git(shop, "branch", "--show-current")], [["coder-1"], "personal"]);
});

test("a session goes on with what the run left in the checkout, and with nothing else: a commit of a person after a start that failed, unfinished work after one that ran", async () => {
  const project = repo("handed");
  const place = { project, worktree: project, branch: "main" };
  const start = git(project, "rev-parse", "HEAD");
  const clean = () => {
    if (existsSync(join(project, ".git/rebase-merge"))) git(project, "rebase", "--abort");
    git(project, "switch", "-q", "main");
    git(project, "reset", "-q", "--hard", start);
    git(project, "clean", "-qf");
  };
  const file = () => writeFileSync(join(project, "personal"), "notes");
  const mended = (text) => writeFileSync(join(project, "personal"), text), draft = (text) => writeFileSync(join(project, "draft"), text);
  const commit = () => { file(); git(project, "add", "."); git(project, "commit", "-qm", "docs: mend"); };
  const rebase = (branch) => {
    commit();
    if (branch) git(project, "switch", "-qC", branch);
    git(project, "-c", "sequence.editor=sed -i 1s/pick/edit/", "rebase", "-qi", "HEAD~1");
  };
  const nothing = () => {};
  const refused = "the agent could not be started: no sign-in", cut = "the agent timed out";
  for (const [reason, during, asked, goesOn] of [
    [refused, null, nothing, true], [refused, null, commit, true], [refused, null, file, false], [refused, null, () => rebase(), false],
    // What the session itself left goes on, and what somebody adds while the owner thinks does not.
    [cut, file, nothing, true], [cut, commit, nothing, true], [cut, () => rebase(), nothing, true],
    [cut, nothing, file, false], [cut, nothing, commit, false], [cut, file, () => writeFileSync(join(project, "personal"), "other"), false],
    [cut, () => rebase(), () => git(project, "checkout", "-qb", "mine"), false],
    // The plugin refused the commit of the session, and the owner mends the page.
    [refused, commit, () => git(project, "commit", "-q", "--allow-empty", "-m", "docs: mend"), true], [refused, commit, () => writeFileSync(join(project, "other"), "notes"), false],
    // They commit the page while other work of the session stays, as it was or not.
    [refused, () => { commit(); draft("draft"); mended("mended"); }, () => git(project, "commit", "-qm", "docs: mend", "personal"), true],
    [refused, () => { commit(); draft("draft"); mended("mended"); }, () => { draft("other"); git(project, "commit", "-qm", "docs: mend", "personal"); }, false],
    // No session leaves these behind that a next one could tell from the work of others.
    [cut, () => rebase("topic"), nothing, false], [cut, () => git(project, "switch", "-q", "--detach"), nothing, false], [cut, () => git(project, "switch", "-qC", "topic"), nothing, false],
  ]) {
    clean();
    if (git(project, "branch", "--list", "mine")) git(project, "branch", "-qD", "mine");
    const history = replay();
    const ran = [];
    T3.ask = () => Effect.sync(() => { asked(); return { value: { choice: "again" } }; });
    T3.agent = history.agent((name) => {
      ran.push(name);
      if (ran.length > 1) return { outcome: "done", value: "done", thread: { threadId: "writer" } };
      during?.();
      return { outcome: "failed", reason, ...(during && { thread: { threadId: "writer" } }) };
    });
    const going = history.run(persist("coder-1", (name, more, thread, since) =>
      attempt(`handed-${++runs}`, name, { client: "codex", preset: "coder", brief: `Paint it.${more}`, checkout: { ...place, at: { head: start, dirty: 0 }, since } }),
    { runId: "handed", cwd: project, where: "", who: "" }));
    const what = `${reason}: ${during}, then ${asked}`;
    if (goesOn) {
      const { left } = await going;
      assert.deepEqual([ran, left.head === git(project, "rev-parse", "HEAD"), left.dirty], [["coder-1", "coder-1-again"], true, git(project, "status", "--porcelain").split("\n").filter(Boolean).length], what);
    } else {
      await assert.rejects(going, /^Error: Expected .*main in /, what);
      assert.deepEqual(ran, ["coder-1"], what);
    }
  }
  clean();
});

// A run whose body begins again over its journal, as after a pause. `restart`: in a new process of the server.
const paused = (name, options) => {
  const project = repo(name, options);
  const id = `${name}-run`;
  const history = replay();
  const checkout = { project, worktree: project, branch: "main", at: { head: git(project, "rev-parse", "HEAD"), dirty: 0 } };
  const pass = ({ restart } = {}) => {
    if (restart) endExecution(id);
    return history.run(Effect.gen(function* () {
      const execution = beginExecution(id);
      if (!execution.again && history.journal.size) for (const started of yield* startedSessions(id)) execution.begun.add(started);
      return yield* attempt(id, "coder-1", { client: "codex", preset: "coder", brief: "Paint it.", checkout });
    }));
  };
  return { project, history, pass, file: join(project, "personal") };
};

test("a pause or a restart between the look at a checkout and the start of its session leads to another look, and one after the start to none", async () => {
  for (const restart of [false, true]) {
    const { history, pass, file } = paused(`stopped-${restart}`);
    // T3 stops before it has started the session.
    T3.agent = { try: () => Effect.fail(new Error("the server stopped")) };
    await assert.rejects(pass(), /the server stopped/);
    writeFileSync(file, "notes");
    let started = 0;
    const work = (then) => { T3.agent = history.agent(() => { started++; return then(); }); };
    work(() => assert.fail("a session started"));
    await assert.rejects(pass({ restart }), /Expected a clean main in .*with 1 uncommitted paths.*Move that away/);
    rmSync(file);
    // Now it starts, and T3 stops while it works.
    work(() => { writeFileSync(file, "of the session"); throw new Error("the server stopped"); });
    await assert.rejects(pass({ restart }), /the server stopped/);
    work(() => ({ outcome: "done", value: "done", thread: { threadId: "writer" } }));
    assert.equal((await pass({ restart })).left.dirty, 1);
    assert.equal(started, 2);
  }
});

// The thread `writer` did something last at such a time that whatever changes from now on is newer than its work.
const over = () => { commands.threads.writer = { threadId: "writer", status: "completed", activeRunId: null, updatedAt: new Date(Date.now() - 4999).toISOString() }; };
const dated = (project, date, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args], { cwd: project, env: { ...process.env, GIT_COMMITTER_DATE: date } });

test("what changes after the thread of a session did something last belongs to nobody, also once a pause or a restart lies in between, and the session's own work goes on", async (t) => {
  t.after(() => { commands.on = null; delete commands.threads.writer; });
  const cut = { outcome: "failed", reason: "the agent timed out", thread: { threadId: "writer" } };
  const old = new Date("2020-01-01");
  for (const [kind, change, undo, found, result] of [
    ["file", ({ file }) => writeFileSync(file, "notes"), ({ file }) => rmSync(file), "personal"],
    ["failed", ({ file }) => writeFileSync(file, "notes"), ({ file }) => rmSync(file), "personal", cut],
    // An archive keeps the time of a file, and a commit takes any date.
    ["restored", ({ file }) => { writeFileSync(file, "notes"); utimesSync(file, old, old); }, ({ file }) => rmSync(file), "personal"],
    ["deleted", ({ project }) => rmSync(join(project, "kept")), ({ project }) => git(project, "restore", "kept"), "kept"],
    ["commit", ({ project }) => dated(project, "2020-01-01T00:00:00Z", "commit", "--allow-empty", "-qm", "docs: mine"), ({ project }) => git(project, "reset", "-q", "--soft", "HEAD~1"), "the last commit"],
  ]) {
    const scene = paused(`late-${kind}`, { files: { kept: "x" } });
    const { project, history, pass } = scene;
    let started = 0;
    T3.agent = history.agent(() => {
      started++;
      // Nothing that the session says of a time counts against it.
      writeFileSync(join(project, "work"), "of the session");
      utimesSync(join(project, "work"), new Date("2040-01-01"), new Date("2040-01-01"));
      dated(project, "2040-01-01T00:00:00Z", "commit", "--allow-empty", "-qm", "feat: work");
      over();
      // T3 stops before the run has seen what the session left.
      commands.on = (command, args) => command === "git" && args.includes("--porcelain=v2") ? refused("the server stopped") : undefined;
      return result ?? { outcome: "done", value: "done", thread: { threadId: "writer" } };
    });
    await assert.rejects(pass(), /the server stopped/);
    commands.on = null;
    await setTimeout(20);
    change(scene);
    for (const restart of [true, false])
      await assert.rejects(pass({ restart }), new RegExp(`The session coder-1 ended at \\S+, and ${found} in \\S+ is newer.*Move that away`), kind);
    undo(scene);
    // A file that comes back is as new as the change.
    if (kind === "deleted") continue;
    assert.deepEqual([(await pass({ restart: true })).left.dirty, started], [1, 1], kind);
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

test("a writer is not asked to mend what a person has to: hooks that lost their trust while it worked stay for the next session", async (t) => {
  const trusted = commands.hooks;
  t.after(() => { commands.hooks = trusted; });
  const shop = mkdtempSync(join(home, "shop-"));
  const work = () => (commands.hooks = principlesHooks.map((hook) => ({ ...hook, trustStatus: "modified" })), "first");
  const { calls, result } = await inShop(t, shop, { "coder-1": work }, { preset: "coder", next });
  assert.deepEqual([calls.length, result.outcome, result.value], [1, "done", "first"]);
  const later = await inShop(t, shop, {}, { preset: "coder", next });
  assert.deepEqual([later.calls.length, later.result.outcome], [0, "failed"]);
  assert.match(later.result.reason, /trust them in \/hooks/);
  // They hide no page that the plugin refuses to another client. Whether that one is mended by then, nobody can tell before
  // the person has trusted them, so they are asked at once.
  commands.hooks = trusted;
  const both = await inShop(t, shop, { "coder-1": () => (paint(shop, true), work()), "coder-1/laws-fix": () => (paint(shop, false), "second") },
    { preset: "coder", next });
  assert.deepEqual([both.calls.length, both.result.outcome, both.result.value], [2, "failed", undefined]);
  assert.match(both.result.reason, /trust them in \/hooks/);
});

test("after a correction the first result never counts: not without a new one that fits, and not while the plugin gives no answer", async (t) => {
  const missing = { outcome: "failed", thread: { threadId: "writer" }, reason: "the agent did not return a result: its turn ended with none accepted" };
  const lost = { outcome: "failed", reason: "the agent's turn was cut short: the server went away" };
  const refusal = /^the agent could not be started: .*: Expected a nonempty list of tags in broken$/;
  for (const [submitted, mended, answers, reason] of [
    [() => missing, true, true, /^the agent did not return a result: /],
    [() => 7, true, true, /^the agent's result did not fit: /],
    [() => lost, true, true, /^the agent's turn was cut short: /],
    // What the plugin still refuses says more than the missing result.
    [() => missing, false, true, refusal],
    [() => missing, true, false, /^the agent did not return a result: /],
    [() => "second", true, false, /^the agent could not be started: .*Unexpected token/],
  ]) {
    const shop = mkdtempSync(join(home, "shop-"));
    let garbled = false;
    const { calls, result } = await inShop(t, shop, {
      "coder-1": () => (paint(shop, true), "first"),
      "coder-1/laws-fix": () => {
        paint(shop, !mended);
        garbled = !answers;
        return submitted();
      },
    }, { preset: "coder", next }, () => garbled ? "no JSON" : undefined);
    assert.equal(calls.length, 2);
    assert.deepEqual([result.outcome, result.value, result.thread.threadId], ["failed", undefined, "writer"], String(reason));
    assert.match(result.reason, reason);
  }
});

test("a writer without the plugin mends the page that the plugin of its reviewer refuses", async (t) => {
  t.after(() => { commands.bare = false; });
  commands.bare = true;
  const shop = mkdtempSync(join(home, "shop-"));
  const { calls, result } = await inShop(t, shop, { "coder-1": () => (paint(shop, true), "first"), "coder-1/laws-fix": () => (paint(shop, false), "second") },
    { preset: "coder", next });
  assert.deepEqual([calls.length, result.outcome, result.value], [2, "done", "second"]);
});

test("QA, which commits nothing, and a review are asked for before they start and not after", async (t) => {
  const shop = mkdtempSync(join(home, "shop-"));
  paint(shop, false);
  const { calls } = await inShop(t, shop, { "coder-1": () => (paint(shop, true), "seen") }, { preset: "utility" });
  assert.equal(calls.length, 1);
});

test("a paused session is replayed with the same file after the container lost its temporary files, and the end of the run removes it", async () => {
  const history = replay();
  const brief = "brief ".repeat(25_000);
  const run = () => history.run(attempt("paused", "code/task", { client: "codex", preset: "coder", brief }));
  let paused = true;
  const paths = [];
  T3.agent = history.agent((_, given) => {
    paths.push(fileIn(given.brief));
    if (paused) throw new Error("paused");
    assert.equal(readFileSync(paths.at(-1), "utf8"), brief);
    return { outcome: "done", value: "read" };
  });
  await assert.rejects(run(), /paused/);
  rmSync(tmp, { recursive: true });
  mkdirSync(tmp);
  paused = false;
  await run();
  assert.equal(paths.length, 2);
  assert.equal(paths[0], paths[1]);
  assert.equal(statSync(join(home, ".t3/workflow-files/paused")).mode & 0o777, 0o700);
  await program.onEnd({}, { id: "paused", outcome: "completed" }).run();
  assert.equal(existsSync(paths[0]), false);
});

test("a coder is handed the last review and the last report, a reviewer every report since that review", () => {
  const history = [
    "### Round 1, coder: done\nr1",
    "### Round 1, review: 8/10, continue\nfix x",
    "### Round 2, coder: ci\nr2",
    "### Round 3, coder: done\nr3",
  ];
  assert.equal(handoff(history), [history[1], history[3]].join("\n\n"));
  assert.equal(handoff(history, undefined, true), history.slice(1).join("\n\n"));
  assert.equal(handoff(history.slice(0, 2)), history[1]);
  assert.equal(handoff([]), "(none yet)");
});

test("only a message over the length T3 accepts is too large", () => {
  assert.ok(tooLarge("the agent could not be started: Could not start the thread: Message exceeds 120,000 characters after expanding quotes (it has 120,446). Shorten it and try again."));
  assert.ok(!tooLarge("the agent timed out"));
  assert.ok(!tooLarge(undefined));
});
