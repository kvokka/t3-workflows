// The message a session starts with: its header, its length, and the file that stands in for a long one. Also what of
// the history a brief hands on.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { provenTo, sandbox } from "../support/repos.mjs";
import { commands, git, principlesHooks, refused, replay } from "../support/runtime.mjs";

const { dir: home, repo, cleanup } = sandbox("brief");
after(cleanup);
const tmp = process.env.TMPDIR = join(home, "tmp");
mkdirSync(tmp);
const { attempt } = await import("../../workflows/src/sessions/brief.mjs");
const { beginExecution, endExecution } = await import("../../workflows/src/engine/executions.mjs");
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

test("a session gets the hints of its brief as they hold at its start, also in the file for a long one and in a thread that has begun", async (t) => {
  t.after(() => { delete commands.threads.writer; commands.runs = {}; });
  const worktree = repo("hinted"), at = { head: git(worktree, "rev-parse", "HEAD"), dirty: 0 };
  const block = (text) => `<hints>\n${text}\n</hints>`;
  let holds = "a lead";
  const leads = [undefined, { what: "hints", text: block("a lead"), now: () => Effect.succeed(block(holds)) }, { what: "words", text: "not in the brief", now: () => assert.fail() }];
  for (const more of [{ preset: "coder" }, { thread: { threadId: "writer" } }]) for (const long of [false, true]) for (const stop of [false, true]) {
    holds = "a lead";
    const id = `hinted-${++runs}`, history = replay(), sent = [];
    T3.agent = history.agent((_, { brief }) => {
      sent.push(brief);
      return { outcome: "done", value: "done", thread: { threadId: "writer" } };
    });
    commands.threads.writer = { threadId: "writer", status: "completed", activeRunId: null, updatedAt: new Date(Date.now() - 6000).toISOString() };
    commands.runs[id] = { run: { runId: id, status: "running", endedAt: null }, steps: [] };
    const brief = `Paint it.\n${block("a lead")}${long ? "x".repeat(MOST) : ""}`;
    beginExecution(id);
    const go = () => history.run(attempt(id, "coder-1", { client: "codex", ...more, project: worktree, checkout: { worktree, branch: "main", at }, brief, leads }));
    if (stop && long) {
      // The run stops after it has saved the brief, and the hint ends before it goes on.
      const { agent } = T3;
      T3.agent = Object.assign(() => Effect.fail(new Error("the server stopped")), { try: () => Effect.fail(new Error("the server stopped")) });
      await assert.rejects(go(), /the server stopped/);
      T3.agent = agent;
      beginExecution(id);
    }
    holds = stop ? "(none)" : "a lead";
    await go();
    const text = long ? readFileSync(fileIn(sent[0]), "utf8") : sent[0];
    endExecution(id);
    assert.ok(text.includes(block(holds)) && (!stop || !text.includes("a lead")), `${JSON.stringify(more)} ${long} ${stop}`);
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
    [() => "second", true, false, /^the agent could not be started: .*something else than JSON: no JSON$/],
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
  assert.equal(handoff(history.slice(0, 2)), history.slice(0, 2).join("\n\n"));
  assert.equal(handoff(history.slice(0, 2), { through: 2, text: "summary" }), ["summary", ...history.slice(0, 2)].join("\n\n"));
  assert.equal(handoff(history.slice(0, 2), undefined, true), history[1]);
  assert.equal(handoff([]), "(none yet)");
});

test("only a message over the length T3 accepts is too large", () => {
  assert.ok(tooLarge("the agent could not be started: Could not start the thread: Message exceeds 120,000 characters after expanding quotes (it has 120,446). Shorten it and try again."));
  assert.ok(!tooLarge("the agent timed out"));
  assert.ok(!tooLarge(undefined));
});

test("what T3 says of a session that broke off reaches the next one without a credential", async (t) => {
  const history = replay();
  const old = commands.on;
  process.env.NPM_TOKEN = "synthetic-diagnosis";
  t.after(() => { delete process.env.NPM_TOKEN; commands.on = old; });
  commands.on = file => file === "t3" ? {
    thread: { threadId: "writer", activeRunId: null, status: "failed" },
    error: "rate limit " + process.env.NPM_TOKEN
  } : undefined;
  const first = { outcome: "failed", thread: {threadId: "writer"}, reason: "the agent's turn was cut short: failed" };
  let brief;
  await history.run(persist("coder", (_, more) => {
    brief = more;
    return Effect.succeed({outcome:"done"});
  }, {}, first));
  assert.match(brief, /rate limit/);
  assert.deepEqual([history.journal.get("coder/diagnosis-1"), brief].map(s => s.includes(process.env.NPM_TOKEN)), [false, false]);
});
