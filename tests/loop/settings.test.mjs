// What a loop settles before its first session: the settings of the person who runs it, and whether Engineering
// Principles would take its sessions.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fakeGitHub } from "../support/github.mjs";
import { loseKey } from "../support/records.mjs";
import { GATE, sandbox } from "../support/repos.mjs";
import { beforeStep, commands, git, records, refused, replay } from "../support/runtime.mjs";

const { dir: tmp, repo, cleanup } = sandbox("loop-settings");
after(cleanup);
process.env.TMPDIR = tmp;
const project = repo("shop", { files: { "t3.json": GATE } });
const file = join(tmp, ".config/t3-workflows/settings.toml");
mkdirSync(dirname(file), { recursive: true });
const settings = (text) => writeFileSync(file, text);
beforeEach(() => {
  records.clear();
  settings("");
  commands.on = null;
});
T3.stop = (reason) => Effect.fail(new Error(reason));
const loop = (await import("../../workflows/review-loop.mjs")).default;
const { tree } = await import("../../workflows/src/git/tree.mjs");

// One run over several passes, as T3 plays it again after a restart. `on` sees each session and may answer in its place.
const started = (id, input = {}) => {
  const sessions = [];
  const run = replay();
  let on;
  T3.agent = run.agent((name, options) => {
    sessions.push([name, options.model?.model]);
    const answer = on?.(name, options);
    if (answer?.outcome) return answer;
    const value = name.startsWith("coder") ? { status: "done", report: "ready", observations: [] }
      : name.startsWith("reviewer") ? { score: 9, findings: [], review: "", observations: [] } : { summary: "done" };
    return { outcome: "done", value };
  });
  const pass = (play) => {
    on = play;
    return run.run(loop.body({ project, task: "Sort the shelf", ...input }, { id }));
  };
  const end = (outcome = "completed") => loop.onEnd({ project, ...input }, { id, outcome }).run();
  return { journal: run.journal, sessions, pass, end };
};

test("a settings file with a key nobody knows ends the run before its first session and names the key", async () => {
  settings('[roles.coder]\nclient = "codex"\nspeed = "fast"\n\n[owner]\nlangauge = "German"\n');
  const { sessions, pass } = started("unknown");
  await assert.rejects(pass(), (error) => {
    for (const key of ["roles.coder.speed", "owner.langauge"]) assert.ok(error.message.includes(key), error.message);
    return true;
  });
  assert.deepEqual(sessions, []);
});

test("a run keeps the settings it started with: an edit of the file reaches the next run alone", async () => {
  settings('[roles]\ncoder = { client = "claude", model = "sonnet" }\n');
  const first = started("before");
  await assert.rejects(first.pass((name) => {
    if (name === "reviewer-1") throw new Error("T3 restarted");
  }), /T3 restarted/);
  settings('[owner]\nlanguage = "German"\n\n[roles]\nreviewer = { model = "haiku" }\nsummarizer = { client = "claude", model = "haiku" }\n');
  await first.pass((name, { brief }) => {
    if (name === "summary") assert.match(brief, /in English/);
  });
  assert.deepEqual(first.sessions, [["coder-1", "sonnet"], ["reviewer-1", "opus"], ["reviewer-1", "opus"], ["summary", "gpt-6.1-terra"]]);
  await first.end();
  const next = started("after");
  await next.pass((name, { brief }) => {
    if (name === "summary") assert.match(brief, /in German/);
  });
  assert.deepEqual(next.sessions, [["coder-1", "gpt-6.3-astra"], ["reviewer-1", "haiku"], ["summary", "haiku"]]);
  await next.end();
});

test("a loop on an issue whose key cannot sign ends before it writes to the store or GitHub, and one without an issue needs no key", async (t) => {
  settings('[commands]\nidentity = "~/.ssh/id_ed25519"\n');
  const issue = "https://github.com/o/shop/issues/1";
  const hub = fakeGitHub("https://github.com/o/shop");
  hub.issue(issue);
  const signed = started("signed", { issue });
  assert.equal((await signed.pass()).disposition, "passed");
  assert.match(hub.issues.get(issue).comments[0].body, /^<!-- proof \S+ -->\nReview loop `signed` started/);
  // The word of its end is signed too, when no step of its journal can be read.
  records.set("cancellation/signed", "idle");
  commands.runs = { signed: { run: {}, steps: [] } };
  await signed.end("cancelled");
  assert.match(hub.issues.get(issue).comments.at(-1).body, /^<!-- proof \S+ -->\n## The review loop `signed` was cancelled/);
  assert.equal(records.has("run-settings/signed"), false);
  loseKey(t, tmp);
  hub.calls = [];
  records.clear();
  const lost = started("lost", { issue });
  await assert.rejects(lost.pass(), /ssh-keygen .* cannot read .*id_ed25519, the key of commands\.identity/);
  assert.deepEqual([lost.sessions, hub.calls], [[], []]);
  assert.equal(lost.journal.has("gh-start"), false);
  assert.deepEqual([...records.keys()].filter((key) => key.startsWith("records/")), []);
  await lost.end("stopped");
  assert.equal((await started("local").pass()).disposition, "passed");
});

test("a page that the plugin cannot read is mended by the coder who wrote it, and one that stays goes to the owner before the CI, who can mend it and go on", async () => {
  const page = join(project, "guide.md");
  commands.on = (command) => {
    if (command === "claude") return [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }];
    if (command !== "python3") return;
    return existsSync(page) ? refused("Expected a nonempty list of tags in guide.md") : { interfaceVersion: 1, split: [] };
  };
  const commit = (...args) => {
    git(project, ...args);
    git(project, "commit", "-qm", "docs: change the guide");
  };
  const write = () => {
    writeFileSync(page, "# Guide\n");
    commit("add", "guide.md");
  };
  const mended = started("mended");
  const result = await mended.pass((name) => {
    if (name === "coder-1") write();
    if (name === "coder-1/laws-fix") commit("rm", "-qf", "guide.md");
  });
  assert.deepEqual([result.disposition, mended.sessions.map(([name]) => name)], ["passed", ["coder-1", "coder-1/laws-fix", "reviewer-1", "summary"]]);
  await mended.end();
  // The correction leaves a commit the plugin takes, but no result. The report of the first commit is not used for it.
  const silent = started("silent");
  let questions = 0;
  T3.ask = (name, { title }) => {
    questions++;
    assert.deepEqual([name, title], ["coder-1/stuck-1", "Result missing or invalid"]);
    assert.ok(![...silent.journal.keys()].some((step) => step.startsWith("ci-1")));
    return Effect.succeed({ value: { choice: "again" } });
  };
  const again = await silent.pass((name, { brief, thread }) => {
    if (name === "coder-1") {
      write();
      return { outcome: "done", value: { status: "done", report: "Added the guide.", observations: [] } };
    }
    if (name === "coder-1/laws-fix") {
      commit("rm", "-qf", "guide.md");
      return { outcome: "failed", thread, reason: "the agent did not return a result: its turn ended with none accepted" };
    }
    if (name === "coder-1-again") {
      assert.equal(thread.threadId, "coder-1");
      return { outcome: "done", value: { status: "done", report: "Took the guide out again.", observations: [] } };
    }
    assert.doesNotMatch(brief, /Added the guide/, name);
    if (name === "reviewer-1") assert.match(brief, /Took the guide out again/);
  });
  assert.deepEqual([again.disposition, questions, silent.sessions.map(([name]) => name)],
    ["passed", 1, ["coder-1", "coder-1/laws-fix", "coder-1-again", "reviewer-1", "summary"]]);
  await silent.end();
  const asked = [];
  const stays = started("stays");
  T3.ask = (name, { title, data }) => {
    asked.push([name, title, data.body, stays.sessions.length]);
    commit("rm", "-qf", "guide.md");
    return Effect.succeed({ value: { choice: "again" } });
  };
  const after = await stays.pass((name) => { if (name === "coder-1") write(); });
  assert.deepEqual([after.disposition, stays.sessions.map(([name]) => name)],
    ["passed", ["coder-1", "coder-1/laws-fix", "coder-1-again", "reviewer-1", "summary"]]);
  assert.deepEqual(asked.map(([name, title, , sessions]) => [name, title, sessions]), [["coder-1/stuck-1", "Start failed", 2]]);
  assert.match(asked[0][2], /refuses a session with the preset coder in .*: Expected a nonempty list of tags in guide\.md/);
  await stays.end();
});

test("a loop that ends without a pass says how it left the worktree, for the one that goes on with it", async (t) => {
  t.after(() => git(project, "clean", "-qf"));
  T3.ask = () => Effect.succeed({ value: { choice: "stop" } });
  const page = join(project, "output");
  const late = { outcome: "failed", thread: { threadId: "writer" }, reason: "the agent timed out" };
  const refusal = { outcome: "failed", reason: "the agent could not be started: no sign-in" };
  for (const [id, input, coder, dirty] of [
    ["unstarted", {}, () => refusal, 0],
    ["timed-out", {}, () => (writeFileSync(page, "of the coder"), late), 1],
    ["one-cycle", { ci: "echo 1 > output; exit 1", ciCycles: 1 }, undefined, 1],
    ["same-failure", { ci: "echo 1 > output; exit 1" }, undefined, 1],
    ["no-gate", { ciCycles: 1, gate: false }, undefined, 0],
  ]) {
    git(project, "clean", "-qf");
    const { gate, ...options } = input;
    if (gate === false) git(project, "rm", "-q", "t3.json"), git(project, "commit", "-qm", "test: no gate");
    const run = started(id, options);
    await assert.rejects(run.pass((name) => name.startsWith("coder") ? coder?.() : undefined));
    const { disposition, left } = records.get(`run-results/${id}`);
    assert.deepEqual([disposition, left?.dirty], ["stopped", dirty], id);
    assert.deepEqual(left, await tree(project).run(), id);
    await run.end();
  }
  git(project, "revert", "--no-edit", "HEAD");
});

test("a loop that is cancelled after its CI keeps the worktree as the CI left it, for the one that goes on with it", async (t) => {
  t.after(() => git(project, "clean", "-qf"));
  const run = started("cancelled", { ci: "echo 1 > output; exit 1" });
  await assert.rejects(run.pass((name) => { if (name === "coder-2") throw new Error("cancelled"); }), /cancelled/);
  const { at } = records.get("review-loop/runs/cancelled");
  assert.equal(at.dirty, 1);
  assert.deepEqual(at, await tree(project).run());
  await run.end();
});

test("a project whose sessions Engineering Principles refuses ends the run before its first session, with what the plugin said", async () => {
  const asked = [];
  const answers = (python) => (command, args) => {
    if (command === "claude") return [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }];
    if (command !== "python3") return;
    asked.push(args.slice(1));
    return python(args.at(-1));
  };
  const check = (preset) => ["/plugin/hooks/session/start.py", "--project", project, "--check-preset", preset];
  commands.on = answers((preset) => preset === "utility" ? refused("engineering/laws/api.md has no title") : { interfaceVersion: 1, split: [] });
  const wrong = started("refused");
  await assert.rejects(wrong.pass(), /refuses a session with the preset utility.*api\.md has no title/s);
  assert.deepEqual([wrong.sessions, asked], [[], ["coder", "utility", "coder", "utility"].map(check)]);
  await wrong.end();
  commands.on = answers(() => ({ interfaceVersion: 1, split: [] }));
  const right = started("accepted");
  assert.equal((await right.pass()).disposition, "passed");
  await right.end();
});

test("a page that a person spoils behind the coder's session waits for them, and the coder never hears of it", async (t) => {
  const page = join(project, "broken.md");
  const { step: before } = T3;
  t.after(() => { T3.step = before; commands.on = null; });
  commands.on = (command) => command === "claude" ? [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }]
    : command === "python3" ? existsSync(page) ? refused("Expected a title in broken.md") : { interfaceVersion: 1, split: [] } : undefined;
  const { pass, sessions, end } = started("spoiled");
  const { step } = T3;
  beforeStep("coder-1/laws-after", () => {
    T3.step = step;
    writeFileSync(page, "mine");
  });
  await assert.rejects(pass(), /Move your work away, then run t3 workflow resume spoiled$/);
  rmSync(page);
  assert.equal((await pass()).disposition, "passed");
  assert.deepEqual(sessions.map(([name]) => name), ["coder-1", "reviewer-1", "summary"]);
  await end();
});

// Uncommitted work of a coder that is gone, and what the run needs then.
const work = join(project, "export.js");
const draft = (text) => writeFileSync(work, text);
const consent = (cause) => /store set '(accepted\/[^']+)' true/.exec(cause.message)[1];
const without = (t, ...more) => t.after(() => {
  for (const file of [work, ...more]) rmSync(file, { force: true });
  git(project, "restore", ".");
  commands.on = null;
});

test("a person's word on the loss of one draft does not cover the next one", async (t) => {
  without(t, join(tmp, "tried"));
  const { pass, end } = started("twice", { ci: 'test -f "$HOME/tried" || { touch "$HOME/tried"; exit 1; }' });
  const { step } = T3;
  const take = (round) => beforeStep(`ci-${round}`, () => {
    T3.step = step;
    rmSync(work);
  });
  take(1);
  records.set(consent(await pass(() => draft("draft")).then(assert.fail, (cause) => cause)), true);
  take(2);
  const again = await pass((name) => { if (name === "coder-2") draft("export const price = 42"); }).then(assert.fail, (cause) => cause);
  assert.match(again.message, /Put the files of the run back, then run t3 workflow resume twice/);
  assert.equal(records.has("run-results/twice"), false);
  await end();
});

test("a coder that could not start is no reason for lost work, and neither is a CI whose result got lost", async (t) => {
  without(t, join(tmp, "ran"));
  const { ask } = T3;
  t.after(() => { T3.ask = ask; });
  T3.ask = () => Effect.sync(() => (rmSync(work), { value: { choice: "again" } }));
  const retried = started("retried");
  await assert.rejects(retried.pass((name) => {
    if (name === "coder-1") draft("export const price = 42");
    if (name === "coder-2") return { outcome: "failed", reason: "the agent could not be started: no sign-in" };
  }), /Put the files of the run back, then run t3 workflow resume retried/);
  await retried.end();
  const cut = started("cut", { ci: 'touch "$HOME/ran"' });
  commands.on = (file, args) => file === "git" && args.includes("--porcelain=v2") && existsSync(join(tmp, "ran")) ? refused("status failed") : undefined;
  await assert.rejects(cut.pass(() => draft("export const price = 42")), /status failed/);
  commands.on = null;
  await setTimeout(20); // the clock of a file system ticks every few milliseconds
  rmSync(work);
  await assert.rejects(cut.pass(), /A script in \S+ ended at \S+, and a part of the work that the run had left uncommitted in \S+ before is gone.* resume cut/);
  assert.equal(records.has("run-results/cut"), false);
  await cut.end();
});

test("a loop that ends at its gate hands on the file that a person had accepted", async (t) => {
  without(t);
  const { pass } = started("edited", { ciCycles: 1 });
  const { step } = T3;
  const file = join(project, "t3.json");
  beforeStep("gate-1", () => {
    T3.step = step;
    writeFileSync(file, `${GATE}\n\n`);
  });
  records.set(consent(await pass(() => writeFileSync(file, `${GATE}\n`)).then(assert.fail, (cause) => cause)), true);
  await assert.rejects(pass(), /CI limit reached/);
  const now = await tree(project).run();
  assert.deepEqual([records.get("run-results/edited").left, records.get("review-loop/runs/edited").at], [now, now]);
});

test("what the summary itself leaves ends the loop as not passed, and the next one finds it", async (t) => {
  without(t);
  for (const [id, outcome] of [["summed", undefined], ["timed", { outcome: "failed", thread: { threadId: "summary" }, reason: "the agent timed out" }]]) {
    const { pass, end } = started(id);
    await assert.rejects(pass((name) => {
      if (name === "summary") draft("from the summary");
      return name === "summary" ? outcome : undefined;
    }), /the tree changed after the gate/);
    const { disposition, left } = records.get(`run-results/${id}`);
    assert.deepEqual([disposition, left], ["stopped", await tree(project).run()]);
    rmSync(work);
    await end();
  }
});

test("a draft that a person deletes after the next session, while the server is down, does not go unnoticed", async (t) => {
  without(t);
  const { pass, journal } = started("lost-draft");
  const { step } = T3;
  beforeStep("coder-2/left", () => {
    T3.step = step;
    throw new Error("the server stopped");
  });
  await assert.rejects(pass((name) => { if (name === "coder-1") draft("work"); }), /the server stopped/);
  const { now } = Date;
  t.mock.method(Date, "now", () => now() + 60_000);
  journal.set("coder-2/idle", new Date(now() - 6000).toISOString());
  rmSync(work);
  await assert.rejects(pass(), /a part of the work that the run had left uncommitted in \S+ before is gone or changed/);
  assert.equal(journal.has("ci-2"), false);
});

test("a red loop gives its summary no file of a person", async (t) => {
  without(t);
  const { pass, sessions } = started("red", { ci: "false", ciCycles: 1 });
  const { step } = T3;
  beforeStep("summary/laws", () => {
    T3.step = step;
    draft("mine");
  });
  await assert.rejects(pass(), /Move your work away, then run t3 workflow resume red/);
  assert.deepEqual([sessions.map(([name]) => name), records.has("run-results/red")], [["coder-1"], false]);
  rmSync(work);
  await assert.rejects(pass(), /CI limit reached/);
});

test("a restart right after a coder that took the output of a red CI away goes on without a question", async (t) => {
  const { pass, end } = started("cleanup", { ci: 'test -f "$HOME/tried" || { touch "$HOME/tried"; echo red >report; exit 1; }' });
  t.after(() => rmSync(join(tmp, "tried"), { force: true }));
  const { step } = T3;
  beforeStep("coder-2/left", () => {
    T3.step = step;
    throw new Error("restart");
  });
  await assert.rejects(pass((name) => { if (name === "coder-2") rmSync(join(project, "report")); }), /restart/);
  const { now } = Date;
  t.mock.method(Date, "now", () => now() + 60_000);
  assert.equal((await pass()).disposition, "passed");
  await end();
});
