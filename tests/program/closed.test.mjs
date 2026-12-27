// Somebody closes the issue of a program, which ends it: before its plan, before its build, before the merge and before the
// next milestone. The program publishes nothing after that, and goes on once the issue is open again.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { branch, cleanup, dir, placeOf, product, run } from "../support/program.mjs";
import { beforeStep, git, records, refused } from "../support/runtime.mjs";

after(cleanup);
const { default: program } = await import("../../workflows/program.mjs");

// A program of up to two milestones, whose issue somebody closes at `when`. `said`: how its run ended. `did`: what it had done by then.
const closedAt = async (when) => {
  const p = product();
  const issue = p.hub.issues.get(p.issue);
  const { start } = T3, { on } = p.hub;
  const did = [];
  const close = (at) => { if (at === when) issue.state = "CLOSED"; };
  T3.agent = p.history.agent(() => {
    did.push("plan");
    close("plan");
    return { outcome: "done", value: { done: false, title: "Export", task: "Export", note: "" } };
  });
  T3.start = (workflow, ...rest) => { did.push(workflow.name); close(workflow.name); return start(workflow, ...rest); };
  p.hub.on = (args, go) => { if (args.join(" ").includes("Milestone 1 merged")) close("report"); return on(args, go); };
  close("start");
  p.ended = await p.play({ milestones: 2 }).then(({ next }) => next, ({ message }) => message);
  Object.assign(p, { did, milestones: () => [...p.hub.issues.values()].filter(({ title }) => title.startsWith("Milestone")).length });
  p.reopen = async () => {
    await program.onEnd(p.input, { ...run, outcome: "failed" }).run();
    p.history.journal.clear();
    issue.state = "OPEN";
    when = "";
    did.length = 0;
    return p.play({ milestones: 1, program: run.id }, { id: "next5678" }).catch(({ message }) => message);
  };
  return p;
};
const merged = (p) => { try { return git(p.origin, "rev-parse", branch) === p.accepted; } catch { return false; } };

// What a run says that goes on after a pause and finds its issue closed.
const WAITS = /Somebody closed \S+, which ends the work on it\. Open it again, then run t3 workflow resume abcd1234\. To give the run up, run t3 workflow cancel abcd1234/;
const nothingWent = (p) => assert.deepEqual([git(p.origin, "branch", "--format=%(refname:short)"), p.hub.pulls], ["main", []]);

for (const [when, did, milestones] of [["start", [], 0], ["plan", ["plan"], 0], ["review-loop", ["plan", "review-loop"], 1]])
  test(`a program whose issue somebody closes at its ${when} ends there with nothing merged, and goes on once the issue is open`, async () => {
    const p = await closedAt(when);
    assert.match(p.ended, /Somebody closed \S+\/issues\/1, which ends the program\./);
    assert.deepEqual([p.did, p.milestones(), merged(p)], [did, milestones, false]);
    assert.match(p.said().at(-1), /Somebody closed this issue\. Open it again, then use `\/t3 resume` to go on\./);
    if (when === "start") return; // it had done nothing that another start wouldn't do
    assert.match(await p.reopen(), /merged into `program\/abcd1234`/);
    assert.deepEqual([p.did, p.milestones(), merged(p)], [["plan", "review-loop"], 1, true]);
  });

test("a program whose issue somebody closes while a milestone is told starts no other one", async () => {
  const p = await closedAt("report");
  assert.match(p.ended, /merged into `program\/abcd1234`[^]*Somebody closed \S+, which ends the program\./);
  assert.deepEqual([p.did, merged(p)], [["plan", "review-loop"], true]);
});

test("a program whose issue somebody closes while its architect plans asks nobody what that wants to know and pushes nothing", async () => {
  const p = product();
  T3.ask = () => assert.fail("the owner is asked");
  T3.agent = p.history.agent(() => {
    p.hub.issues.get(p.issue).state = "CLOSED";
    writeFileSync(join(placeOf(p), "ROADMAP.md"), "Soon\n");
    git(placeOf(p), "add", ".");
    git(placeOf(p), "commit", "-qm", "docs: roadmap");
    return { outcome: "done", value: { done: false, title: "", task: "", note: "", question: "Which columns?" } };
  });
  await assert.rejects(p.play(), /Somebody closed \S+, which ends the program\./);
  nothingWent(p);
});

// A program whose issue somebody closes while its run waits for them.
const waiting = async (step) => {
  const p = product();
  const { start } = T3;
  T3.start = (workflow, input, options) => {
    if (step === "build") p.hub.issues.get(p.issue).state = "CLOSED";
    return start(workflow, input, options);
  };
  const go = (more) => p.play({ milestones: 1, ...more }).catch(({ message }) => message);
  return { p, go, close: () => { p.hub.issues.get(p.issue).state = "CLOSED"; } };
};
const once = (name, act) => {
  let done = false;
  beforeStep(name, () => { if (!done) act(); done = true; });
};

test("a program whose issue somebody closes during a build asks nobody about the merge and pushes nothing", async () => {
  const { p, go } = await waiting("build");
  T3.ask = () => assert.fail("the owner is asked");
  assert.match(await go({ autoMerge: false }), /Somebody closed \S+, which ends the program\. Export is not merged\. Its work is on milestone\/abcd1234-m1\./);
  nothingWent(p);
});

test("a program that waits for a person right before its merge merges nothing once somebody has closed its issue", async () => {
  const { p, go, close } = await waiting();
  const file = join(placeOf(p), "draft");
  once("merge-1", () => writeFileSync(file, "mine"));
  assert.match(await go(), /Move your work away, then resume the run/);
  close();
  rmSync(file);
  assert.match(await go(), WAITS);
  nothingWent(p);
  assert.notEqual(git(p.project, "rev-parse", branch), p.accepted);
  p.hub.reopen(p.issue);
  assert.match(await go(), /merged into `program\/abcd1234`/);
});

test("a program publishes to no fork that somebody gave its checkout as origin meanwhile, and goes on with the old address", async () => {
  const { p, go } = await waiting();
  const fork = join(dir, "fork.git");
  git(dir, "clone", "-q", "--bare", p.origin, fork);
  once("publish-1", () => git(p.project, "remote", "set-url", "origin", fork));
  for (let i = 0; i < 2; i++) assert.match(await go(), /^The origin of \S+ was \S+\/shop\d+ when the run began, and is \S+\/fork now\. Point it there again with git remote set-url origin, then resume the run$/);
  assert.equal(git(fork, "branch", "--list", branch), "");
  git(p.project, "remote", "set-url", "origin", p.origin);
  assert.match(await go(), /merged into `program\/abcd1234`/);
});

test("the comparison of a milestone goes to no such fork either, and to the old address later", async () => {
  for (const side of ["before", "after"]) writeFileSync(join(dir, `${side}.txt`), side);
  const p = product({ pair: true });
  const go = () => p.play({ milestones: 1 }).then(assert.fail, ({ message }) => message);
  const fork = join(dir, "pair.git"), shots = `shots/${branch}/${run.id}`;
  git(dir, "clone", "-q", "--bare", p.origin, fork);
  once("comparison-push-platform", () => git(p.project, "remote", "set-url", "origin", fork));
  assert.match(await go(), /^The origin of /);
  git(p.project, "remote", "set-url", "origin", p.origin);
  assert.match(await go(), /merged into `program\/abcd1234`/);
  assert.deepEqual([git(fork, "branch", "--list", "shots/*"), git(p.origin, "show", `${shots}:after.txt`)], ["", "after"]);
});

test("a program whose push a hook refuses pushes nothing once somebody has closed its issue, and publishes its merge after a new start", async () => {
  const { p, go, close } = await waiting();
  const hook = join(p.project, ".git/hooks/pre-push");
  mkdirSync(dirname(hook), { recursive: true });
  once("publish-1", () => writeFileSync(hook, "#!/bin/sh\necho refused >&2\nexit 1\n", { mode: 0o755 }));
  assert.match(await go(), /refused/);
  close();
  rmSync(hook);
  assert.match(await go(), WAITS);
  nothingWent(p);
  await program.onEnd(p.input, { ...run, outcome: "failed" }).run();
  p.history.journal.clear();
  p.hub.reopen(p.issue);
  T3.agent = p.history.agent(() => ({ outcome: "done", value: { done: false, title: "Export", task: "Export", note: "" } }));
  assert.match(await p.play({ milestones: 1, program: run.id }, { id: "next5678" }).catch(({ message }) => message), /merged into `program\/abcd1234`/);
  assert.equal(git(p.origin, "rev-parse", branch), p.accepted);
});

test("a program whose issue somebody closes during the review of its goal tells no end and makes no pull request ready", async () => {
  const p = product();
  const sessions = [];
  T3.agent = p.history.agent((name) => {
    sessions.push(name);
    if (name.startsWith("completion")) {
      p.hub.issues.get(p.issue).state = "CLOSED";
      return { outcome: "done", value: { gaps: [] } };
    }
    writeFileSync(join(placeOf(p), "ROADMAP.md"), "Done\n");
    git(placeOf(p), "add", ".");
    git(placeOf(p), "commit", "-qm", "docs: roadmap");
    return { outcome: "done", value: { done: true, note: "Export complete", coverage: [{ criterion: "Export", repo: "platform", file: "ROADMAP.md", line: 1 }] } };
  });
  await assert.rejects(p.play(), /Somebody closed \S+, which ends the program\./);
  assert.deepEqual([sessions.length, p.hub.pulls.filter((pull) => !pull.isDraft), p.said().filter((body) => body.includes("the goal is reached"))], [2, [], []]);
  assert.match(p.said().at(-1), /Somebody closed this issue\. Open it again/);
});

test("a program that couldn't deliver its goal at first delivers nothing once somebody has closed its issue", async () => {
  for (const [call, change] of [["pr ready", (p) => assert.ok(p.hub.pulls[0].isDraft)], ["pr create", (p) => assert.deepEqual(p.hub.pulls, [])], ["push", nothingWent]]) {
    const p = product();
    const hook = join(p.project, ".git/hooks/pre-push");
    mkdirSync(dirname(hook), { recursive: true });
    if (call === "push") once("gh-branch-end-1-platform", () => writeFileSync(hook, "#!/bin/sh\necho 'the network cable is gone' >&2\nexit 1\n", { mode: 0o755 }));
    const { on } = p.hub;
    p.hub.on = (args, go) => args.slice(0, 2).join(" ") === call ? refused("the network cable is gone") : on(args, go);
    T3.agent = p.history.agent((name) => {
      if (name.startsWith("completion")) return { outcome: "done", value: { gaps: [] } };
      writeFileSync(join(placeOf(p), "ROADMAP.md"), "Done\n");
      git(placeOf(p), "add", ".");
      git(placeOf(p), "commit", "-qm", "docs: roadmap");
      return { outcome: "done", value: { done: true, note: "Export complete", coverage: [{ criterion: "Export", repo: "platform", file: "ROADMAP.md", line: 1 }] } };
    });
    await assert.rejects(p.play(), /network cable/);
    p.hub.on = on;
    rmSync(hook, { force: true });
    p.hub.issues.get(p.issue).state = "CLOSED";
    await assert.rejects(p.play(), WAITS);
    change(p);
    assert.doesNotMatch(p.said().join(), /the goal is reached/);
    p.hub.reopen(p.issue);
    assert.equal((await p.play()).note.split("\n")[0], "Export complete");
    assert.ok(!p.hub.pulls[0].isDraft);
  }
});

test("a program whose issue somebody closes while QA looks at its stand leaves none up", async () => {
  const up = join(dir, "stand-is-up");
  const p = product({ plan: { qa: [{ id: "export", action: "Export the orders" }] }, scripts: { "stack-up": `touch '${up}'`, "stack-down": `rm -f '${up}'` } });
  const plan = { done: false, title: "Export", task: "Export", note: "", qa: [{ id: "export", action: "Export the orders" }] };
  T3.agent = p.history.agent((name) => {
    if (!name.startsWith("qa-")) return { outcome: "done", value: plan };
    assert.ok(existsSync(up));
    p.hub.issues.get(p.issue).state = "CLOSED";
    return { outcome: "done", value: { checks: [], report: "None" } };
  });
  await assert.rejects(p.play(), /Somebody closed \S+, which ends the program\. Export is not merged/);
  await program.onEnd(p.input, { ...run, outcome: "stopped" }).run();
  assert.ok(!existsSync(up));
  assert.deepEqual([...records.keys()].filter((key) => key.startsWith("stands/")), []);
});
