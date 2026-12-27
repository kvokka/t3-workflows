// Somebody closes the issue of a loop, or that of the run which waits for it, at any moment. No session, script, or question begins after that. The loop
// ends at its next step, or waits where it had stopped for a person, and goes on once the issue is open again.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fakeGitHub } from "../support/github.mjs";
import { keepSettings } from "../support/records.mjs";
import { sandbox } from "../support/repos.mjs";
import { beforeStep, commands, records, refused, replay } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("loop-closed");
after(cleanup);
process.env.TMPDIR = dir;
Object.assign(T3, { stop: (reason) => Effect.fail(new Error(reason)), subject: () => Effect.void });
const { endExecution } = await import("../../workflows/src/engine/executions.mjs");
const { runFiles } = await import("../../workflows/src/engine/files.mjs");
const { default: loop } = await import("../../workflows/review-loop.mjs");
const url = "https://github.com/o/shop";
const issue = `${url}/issues/1`;
let scenes = 0;

// A loop on `issue` by itself, or one of a run on it with `child`. Somebody closes the issue in the session `when`. `did`: its sessions, questions and
// CI runs. `go()`: how it ends or pauses, also once more. `acts`: what a session gives, by its name.
const stage = (when, { child, acts = {}, say = "again", ci, thread } = {}) => {
  records.clear();
  endExecution("closed");
  const project = repo(`shop-${++scenes}`, { files: { "t3.json": JSON.stringify({ scripts: [{ name: "ci", command: ci ?? `echo ci >>'${join(dir, `did-${scenes}`)}'` }] }) } });
  const hub = fakeGitHub(url);
  hub.issue(issue);
  commands.on = null;
  commands.runs = { closed: { steps: [] }, epic: { run: { endedAt: null, status: "waiting" }, steps: [] } };
  const history = replay();
  const s = { project, did: [], close: () => { hub.issues.get(issue).state = "CLOSED"; }, open: () => hub.reopen(issue), gone: () => hub.remove(issue), history,
    said: () => hub.issues.get(issue).comments.map(({ body }) => body).join("\n") };
  const at = (name) => { if (s.did.push(name) && name === when) s.close(); when = name === when ? "" : when; };
  T3.agent = history.agent((name) => {
    at(name);
    return acts[name]?.() ?? { outcome: "done", thread: { threadId: name }, value: name.startsWith("reviewer") ? { score: 9, findings: [], review: "good", observations: [] }
      : name === "summary" ? { summary: "done" } : { status: "done", report: "work", observations: [] } };
  });
  T3.ask = (name) => Effect.sync(() => (at(name), acts[name]?.(), { value: { choice: say, reason: "Yes" } }));
  if (child) {
    keepSettings("epic");
    records.set(`worktrees${project}`, ["epic"]);
    records.set("children/review-loop/closed", { parent: "epic", id: "closed", workflow: "review-loop", key: "closed" });
  }
  const input = { project, task: "Work", ...(thread && { thread }), ...(child ? { parent: { run: "epic", key: "closed", tag: "m1", branch: "main", issue } } : { issue }) };
  s.go = () => history.run(loop.body(input, { id: "closed" })).then(({ outcome }) => outcome, ({ message }) => message);
  return s;
};
const ENDS = /^not passed: somebody closed \S+\/issues\/1, which ends the work on it\./;
const WAITS = /^Somebody closed \S+\/issues\/1, which ends the work on it\. Open it again, then run t3 workflow resume closed\./;
const ran = (s) => [...s.history.journal.keys()].filter((name) => /^ci-\d/.test(name));

for (const child of [false, true]) {
  const whose = child ? "of a run whose issue" : "whose issue";
  test(`a loop ${whose} somebody closes during a session begins nothing after that`, async () => {
    for (const [when, did, ci] of [["coder-1", ["coder-1"], []], ["reviewer-1", ["coder-1", "reviewer-1"], ["ci-1"]]]) {
      const s = stage(when, { child });
      assert.match(await s.go(), ENDS, when);
      assert.deepEqual([s.did, ran(s)], [did, ci], when);
    }
  });

  test(`a loop ${whose} somebody closes while it waits for them starts no session, and goes on once the issue is open`, async () => {
    const s = stage("", { child });
    const file = join(s.project, "draft");
    const { step } = T3;
    T3.step = Object.assign((name, ...rest) => {
      if (name === "coder-1/checkout" && !s.wrote) writeFileSync(file, s.wrote = "mine");
      return step(name, ...rest);
    }, { try: step.try });
    assert.match(await s.go(), /Move your work away/);
    rmSync(file);
    s.close();
    assert.match(await s.go(), WAITS);
    assert.deepEqual(s.did, []);
    s.open();
    assert.match(await s.go(), /^passed/);
    T3.step = step;
  });
}

test("a loop asks nobody and tries no other session once somebody has closed its issue", async () => {
  const blocked = { outcome: "done", thread: { threadId: "coder-1" }, value: { status: "blocked", question: "Which colour?", report: "", observations: [] } };
  const asking = stage("coder-1", { acts: { "coder-1": () => blocked } });
  assert.match(await asking.go(), ENDS);
  assert.deepEqual(asking.did, ["coder-1"]);
  const failing = stage("coder-1", { acts: { "coder-1": () => ({ outcome: "failed", reason: "the agent could not be started: no seat" }) } });
  assert.match(await failing.go(), WAITS);
  assert.deepEqual(failing.did, ["coder-1"]);
  const answering = stage("coder-1/stuck-1", { acts: { "coder-1": () => ({ outcome: "failed", reason: "the agent could not be started: no seat" }) } });
  assert.match(await answering.go(), WAITS);
  assert.deepEqual(answering.did, ["coder-1", "coder-1/stuck-1"]);
  answering.open();
  assert.match(await answering.go(), /^passed/);
});

test("a loop whose issue somebody closes around its CI starts neither that nor a review", async () => {
  const before = stage("");
  const file = join(before.project, "draft"), ci = join(dir, `did-${scenes}`);
  let tries = 0;
  beforeStep("ci-1", () => { if (!tries++) writeFileSync(file, "mine"); });
  assert.match(await before.go(), /Move your work away/);
  rmSync(file);
  before.close();
  assert.match(await before.go(), WAITS);
  assert.ok(!existsSync(ci));
  const during = stage("");
  beforeStep("keep-ci-1", during.close);
  assert.match(await during.go(), ENDS);
  assert.deepEqual(during.did, ["coder-1"]);
});

test("a loop runs none of the checks that its coder asked for once somebody has closed its issue, and the rest once it is open", async () => {
  for (const [when, ran, says] of [["keep-ci-1", "", ENDS], ["check-1-2", "one\n", WAITS]]) {
    const log = join(dir, `checks-${scenes}`);
    const checks = ["one", "two"].map((word) => ({ command: `echo ${word} >>'${log}'`, why: "It decides" }));
    const s = stage("", { acts: { "coder-1": () => ({ outcome: "done", thread: { threadId: "coder-1" }, value: { status: "done", report: "work", observations: [], checks } }) } });
    writeFileSync(log, "");
    let done = false;
    beforeStep(when, () => { if (!done) s.close(); done = true; });
    assert.match(await s.go(), says, when);
    assert.equal(readFileSync(log, "utf8"), ran);
    if (says === ENDS) continue;
    s.open();
    assert.match(await s.go(), /^passed/);
    assert.equal(readFileSync(log, "utf8"), "one\ntwo\n");
  }
});

test("a loop whose issue somebody closes during a CI that leaves a file ends with that file, and still waits for an edit of a person", async () => {
  for (const edited of [false, true]) for (const child of [false, true]) {
    const check = [{ command: "true", why: "It decides" }];
    const s = stage("", { child, ci: "echo generated >report", acts: { "coder-1": () => ({ outcome: "done", thread: { threadId: "coder-1" }, value: { status: "done", report: "work", observations: [], checks: check } }) } });
    beforeStep("keep-ci-1", s.close);
    if (edited) beforeStep("end-tree", () => writeFileSync(join(s.project, "draft"), "mine"));
    assert.match(await s.go(), edited ? /Move your work away/ : ENDS);
    assert.equal(readFileSync(join(s.project, "report"), "utf8"), "generated\n");
  }
});

test("a script that waits for its turn never begins once somebody has closed the issue, and runs once it is open again", async () => {
  const places = runFiles("project-ci");
  mkdirSync(places, { recursive: true });
  for (const child of [false, true]) for (const checks of [undefined, [{ command: `echo checked >>"$HOME/turns"`, why: "It decides" }]]) {
    rmSync(join(process.env.HOME, "turns"), { force: true });
    const s = stage("", { child, ci: checks ? "true" : 'echo ci >>"$HOME/turns"', acts: { "coder-1": () => ({ outcome: "done", thread: { threadId: "coder-1" }, value: { status: "done", report: "work", observations: [], ...(checks && { checks }) } }) } });
    const free = () => { try { execFileSync("flock", ["-n", s.project, "true"]); return true; } catch { return false; } };
    let ended;
    beforeStep(checks ? "check-1-1" : "ci-1", async () => {
      if (ended) return;
      const held = [0, 1].map((n) => spawn("flock", [join(places, String(n)), "sh", "-c", "echo held; read -r _"], { stdio: ["pipe", "pipe", "inherit"] }));
      await Promise.all(held.map((one) => once(one.stdout, "data")));
      ended = (async () => {
        while (free()) await setTimeout(10);
        s.close();
        for (const one of held) one.stdin.end();
      })();
    });
    assert.match(await s.go(), WAITS);
    await ended;
    assert.ok(!existsSync(join(process.env.HOME, "turns")));
    s.open();
    let kept;
    beforeStep("keep-ci-1", () => { kept = records.get("closed/closed"); });
    assert.match(await s.go(), /^passed/);
    if (!checks) assert.equal(kept, false); // a restart right after the script finds the issue open
    assert.equal(readFileSync(join(process.env.HOME, "turns"), "utf8"), checks ? "checked\n" : "ci\n");
  }
});

test("a loop asks nothing on an issue that somebody closes while its question goes out, and tells everybody once it is open again", async () => {
  for (const when of ["gh-owner-coder-1", "notify-owner-coder-1"]) {
    let asked = false;
    commands.threads = { chat: { threadId: "chat", status: "idle", activeRunId: null } };
    const value = { status: "blocked", question: "Which colour?", report: "", observations: [] };
    const s = stage("", { thread: "chat", acts: { "coder-1": () => ({ outcome: "done", thread: { threadId: "coder-1" }, value }), "owner-coder-1": () => { asked = true; } } });
    let done = false;
    beforeStep(when, () => { if (!done) s.close(); done = true; });
    assert.match(await s.go(), WAITS);
    assert.ok(!asked);
    const notices = () => [...records.keys()].filter((key) => key.includes("notify-owner-coder-1"));
    assert.deepEqual(notices(), []);
    if (when.startsWith("gh-")) assert.doesNotMatch(s.said(), /Which colour/);
    s.open();
    await s.go();
    assert.ok(asked);
    assert.equal(notices().length, 1);
    assert.equal(s.said().split("Which colour").length, 2);
  }
});

test("a loop that has seen its issue closed goes on only once GitHub says that it is open", async () => {
  const s = stage("", { child: true });
  let closed = false;
  beforeStep("ci-1", () => { if (!closed) s.close(); closed = true; });
  assert.match(await s.go(), WAITS);
  const { gh } = commands;
  commands.gh = () => refused("HTTP 401");
  assert.match(await s.go(), WAITS);
  endExecution("closed"); // the server starts again
  assert.match(await s.go(), WAITS);
  assert.deepEqual([s.did, ran(s)], [["coder-1"], []]);
  commands.gh = gh;
  s.open();
  assert.match(await s.go(), /^passed/);
});

test("a loop that has seen its issue closed right before a question still waits after a restart while GitHub is away", async () => {
  const value = { status: "blocked", question: "Which colour?", report: "", observations: [] };
  const s = stage("", { acts: { "coder-1": () => ({ outcome: "done", thread: { threadId: "coder-1" }, value }) } });
  let closed = false;
  beforeStep("gh-owner-coder-1", () => { if (!closed) s.close(); closed = true; });
  assert.match(await s.go(), WAITS);
  endExecution("closed");
  commands.gh = () => refused("HTTP 401");
  assert.match(await s.go(), WAITS);
  assert.deepEqual(s.did, ["coder-1"]);
});

test("a loop waits while GitHub can't say whether somebody closed its issue, and goes on with one that is gone", async () => {
  for (const [at, did, ci] of [["reviewer-1/open", ["coder-1"], ["ci-1"]], ["ci-1", ["coder-1"], []]]) {
    let down = false, met = false;
    const s = stage(""), { gh } = commands;
    beforeStep(at, () => { down = !met; met = true; });
    commands.gh = (args, options) => down && args.join(" ").includes("{ url state }") ? refused("offline") : gh(args, options);
    assert.match(await s.go(), /^GitHub does not say whether somebody closed \S+\/issues\/1: .*offline.*\. Once it answers, run t3 workflow resume closed$/, at);
    assert.deepEqual([s.did, ran(s)], [did, ci], at);
    down = false;
    s.gone();
    assert.match(await s.go(), /^passed/, at);
  }
});

test("a question that GitHub can't take yet, since it doesn't say whether somebody closed the issue, gets there once it does", async () => {
  const value = { status: "blocked", question: "Which colour?", report: "", observations: [] };
  let down = false, met = false;
  const s = stage("", { acts: { "coder-1": () => ({ outcome: "done", thread: { threadId: "coder-1" }, value }), "coder-2": () => ({ outcome: "done", thread: { threadId: "coder-1" }, value: { ...value, status: "done" } }) } });
  const { gh } = commands;
  beforeStep("gh-owner-coder-1", () => { down = !met; met = true; });
  commands.gh = (args, options) => down && args.join(" ").includes("{ url state }") ? refused("offline") : gh(args, options);
  assert.match(await s.go(), /^GitHub does not say/);
  down = false;
  await s.go();
  assert.match(s.said(), /Which colour/);
});

test("a loop that has ended with its issue writes no summary where GitHub is away by then, also after a restart", async () => {
  for (const restart of [false, true]) {
    const s = stage("coder-1");
    const { gh } = commands;
    let cut = restart;
    beforeStep("open-end", () => {
      commands.gh = () => refused("HTTP 401");
      if (cut) throw new Error("cut");
    });
    if (restart) assert.match(await s.go(), /cut/);
    if (restart) endExecution("closed");
    cut = false;
    assert.match(await s.go(), ENDS);
    assert.deepEqual(s.did, ["coder-1"]);
    commands.gh = gh;
  }
});
