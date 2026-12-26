// How a run of a program ends: at its limit, on the owner's stop, by handing over to the next milestone, or because it
// cannot go on. The accepted commit is on origin before the last report, and nothing after it is pushed: the scenarios
// move the local branch at that boundary.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { startedBy } from "../support/records.mjs";
import { CRASH, sandbox } from "../support/repos.mjs";
import { beforeStep, commands, fakeStart, fakeStep, git, records, refused, replay } from "../support/runtime.mjs";

Object.assign(T3, { stop: (reason) => Effect.fail(new Error(reason)), subject: () => Effect.void });
const { default: program } = await import("../../workflows/program.mjs");
const { successorKey } = await import("../../workflows/src/program/stop.mjs");
const { runFiles } = await import("../../workflows/src/engine/files.mjs");
const { inspectPair } = await import("../../workflows/src/evidence/comparison.mjs");

const { dir, repo, cleanup } = sandbox("program-end");
after(cleanup);
process.env.TMPDIR = dir;
// The owner opens T3 at another address than it listens at.
mkdirSync(join(dir, ".config/t3-workflows"), { recursive: true });
writeFileSync(join(dir, ".config/t3-workflows/settings.toml"), '[owner]\nt3_url = "https://t3.example.org/"\n');
const run = { id: "abcd1234" };
const branch = "program/abcd1234";
commands.runs[run.id] = { steps: [] };
const { GIT_CONFIG_GLOBAL } = process.env;
let scenarios = 0;

// A program of one repository whose milestone is planned as `plan` says, built, merged and closed; the close leaves an
// unreviewed commit on the local branch. `lost`: the reply to the start of the next run. `pair`: the build has a
// comparison. `pushes` counts the workflow's own.
const product = ({ ci = "true", plan = {}, lost, pair } = {}) => {
  process.env.GIT_CONFIG_GLOBAL = GIT_CONFIG_GLOBAL;
  records.clear();
  const name = `shop${++scenarios}`;
  const project = repo(name, { files: { "t3.json": JSON.stringify({ scripts: [{ name: "ci", command: ci }] }) }, origin: true });
  const hub = fakeGitHub(`https://github.com/o/${name}`);
  const issue = hub.issue(`${hub.url}/issues/1`, { title: "Export" }).url;
  const p = { project, origin: `${project}.git`, hub, issue, runs: [], pushes: 0, history: replay() };
  p.said = () => hub.issues.get(issue).comments.map((c) => c.body);
  p.input = { project, issue, goal: "Export", planReviewers: [] };
  p.play = (more, id = run) => p.history.run(program.body({ ...p.input, ...more }, id));
  commands.on = (file, args) => {
    if (file === "git" && args[0] === "push" && !args.includes("--dry-run")) p.pushes++;
    return file === "node" ? "Usage" : undefined;
  };
  hub.on = (args, go) => {
    if (args[1] === "close") {
      assert.equal(git(p.origin, "rev-parse", branch), p.accepted);
      git(p.worktree, "commit", "--allow-empty", "-qm", "unreviewed");
    }
    return go();
  };
  T3.agent = p.history.agent(() => ({ outcome: "done", value: { done: false, title: "Export", task: "Export", note: "", ...plan } }));
  T3.runs = () => Effect.succeed(p.runs);
  T3.start = fakeStart(async ({ name }, input, { key }) => {
    if (name === "program") {
      assert.equal(key, "abcd1234/m2/abcd1234");
      p.runs.push({ id: "next", workflow: name, status: "running", key, endedAt: null });
      if (lost) throw new Error("lost reply");
      return { runId: "next" };
    }
    assert.equal(name, "review-loop");
    const { worktree } = Object.assign(p, { worktree: input.worktree });
    git(worktree, "commit", "--allow-empty", "-qm", "reviewed");
    p.accepted = git(worktree, "rev-parse", "HEAD");
    const base = git(worktree, "rev-parse", "HEAD~");
    records.set("run-results/build", { disposition: "passed", outcome: "reviewed", worktree, score: 10, head: p.accepted,
      branch: git(worktree, "branch", "--show-current"), summary: "",
      ...(pair && { comparison: await inspectPair(dir, { base, head: p.accepted, format: "txt", description: "Export adds headers" }, base, p.accepted).run() }) });
    p.runs.push({ id: "build", title: "Built", workflow: name, status: "completed", key, endedAt: "now" });
    return { runId: "build" };
  });
  return p;
};
// What every end after a merge leaves: the pull request and origin at the accepted commit, the later one unpushed.
const delivered = (p) => {
  assert.ok(p.said().at(-1).includes(p.hub.pulls[0].url));
  assert.deepEqual(p.hub.pulls.map((pull) => [pull.headRefOid, pull.isDraft]), [[p.accepted, true]]);
  assert.notEqual(git(p.project, "rev-parse", branch), p.accepted);
  assert.equal(git(p.origin, "rev-parse", branch), p.accepted);
  assert.equal(p.pushes, 1);
};

test("at the limit of milestones the program ends on the accepted commit, and a comparison its hook refused is reported, not pushed", async () => {
  for (const side of ["before", "after"]) writeFileSync(join(dir, side + ".txt"), side + " PRIVATE-token");
  const p = product({ pair: true });
  // The person's own hooks, whose pre-commit refuses a file as a secret scanner would.
  const hooks = join(dir, "hooks");
  mkdirSync(hooks);
  writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\n! git grep --cached PRIVATE-token\n", { mode: 0o755 });
  process.env.GIT_CONFIG_GLOBAL = join(dir, "hooked");
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[core]\n\thooksPath = ${hooks}\n[user]\n\tname = t\n\temail = t@example.org\n`);
  await assert.rejects(p.play({ milestones: 1 }), /limit of milestones/);
  assert.match(p.said().at(-1), /limit of milestones.*\/t3 resume/s);
  assert.ok(!p.said().at(-1).includes(dir));
  assert.match(p.history.journal.get("comparison-commit-platform").reason, /PRIVATE-token/);
  assert.match(p.said().at(-2), /Comparison left out.*Comparison not committed.*\[comparison-commit-platform\].*run=abcd1234/s);
  assert.ok(!p.hub.calls.join("\n").includes("PRIVATE-token"));
  delivered(p);
  // A replay without the hook leaves the commit alone: nothing more is pushed.
  rmSync(join(hooks, "pre-commit"));
  await assert.rejects(p.play({ milestones: 1 }), /limit of milestones/);
  delivered(p);
});

test("the owner's stop ends the program after the merge, and the architect's word and what it left to the owner say where to answer", async () => {
  const p = product({ plan: { note: "CSV comes first", decisions: ["Pick a currency"] } });
  records.set("program-stops/abcd1234", { url: p.issue, hard: false, command: 7 });
  await assert.rejects(p.play({ milestones: 2, thread: "owner" }), /owner stopped/);
  assert.match(p.said().at(-1), /owner stopped.*\/t3 resume/s);
  const plan = p.said().find((body) => body.startsWith("## Milestone 1 planned: Export"));
  assert.match(plan, /💬 CSV comes first\n\n🙋 \*\*Needs you\*\*[^]*- Pick a currency\n\n📎 The milestone: \S+\/issues\/2 · the roadmap: \S+\/blob\/program\/abcd1234\/ROADMAP\.md\n\nAn answer is a comment here/);
  assert.match(records.get("notifications/owner/abcd1234/plan"), /💬 CSV comes first[^]*Pick a currency\n\nAn answer is a comment on \S+\/issues\/1:/);
  delivered(p);
});

for (const reply of ["given", "lost"])
  test(`a cancel after the start of the next run with its reply ${reply} cancels that run alone, and a run of the chain started late stops`, async () => {
    const lost = reply === "lost";
    const p = product({ lost });
    // A stop the owner took back holds nothing up.
    records.set("program-stops/abcd1234", { url: null, hard: false, command: 7 });
    const ran = p.play({ milestones: 2 });
    if (lost) await assert.rejects(ran, /lost reply/);
    else assert.equal((await ran).next, "next");
    assert.ok(!p.said().some((body) => body.startsWith("## Milestone 1 planned")));
    delivered(p);
    const other = { workflow: "program", status: "running", endedAt: null };
    // A restart of the program has a chain of its own. A person gave a program of theirs the key of a successor.
    startedBy("restarted", { workflow: "program", key: successorKey(run.id, 2, "other") });
    p.runs.push({ ...other, id: "restart", key: successorKey(run.id, 2, "other") }, { ...other, id: "stranger", key: successorKey(run.id, 3, run.id) },
      { ...other, id: run.id, key: successorKey(run.id, 1, run.id) });
    const cancelled = [];
    T3.cancel = (id) => Effect.sync(() => {
      assert.equal(records.get("program-stops/abcd1234").hard, true);
      cancelled.push(id);
      p.runs.find((r) => r.id === id).endedAt = "now";
    });
    const cancel = () => program.onEnd(p.input, { ...run, outcome: "cancelled", reason: "PRIVATE-cancel" }).run();
    await cancel();
    await cancel();
    assert.deepEqual(cancelled, ["next"]);
    assert.ok(!p.hub.calls.join("\n").includes("PRIVATE-cancel"));
    assert.match(p.said().at(-1), /run `abcd1234` was cancelled.*\(https:\/\/t3\.example\.org\/workflows\?run=abcd1234\)/s);
    assert.ok(!records.has("program-stops/other"));
    const late = { ...p.input, program: run.id, chain: { first: run.id, milestone: 2, report: "" } };
    await assert.rejects(replay().run(program.body(late, { id: "next" })), /stopped the program before milestone 2/);
    // Whoever writes such an input by hand gets no program in the middle of its chain.
    for (const [id, chain] of [["late", late.chain], ["stranger", { ...late.chain, milestone: 3 }]])
      await assert.rejects(replay().run(program.body({ ...late, chain }, { id })), /No run of the program abcd1234 handed milestone \d to this one\. Start it without `chain`/);
  });

test("a program whose issue holds all the sub-issues GitHub takes plans its milestone, opens none and builds nothing", async () => {
  const p = product();
  for (let i = 0; i < 100; i++) p.hub.issue(`${p.hub.url}/issues/${i + 10}`, { parent: p.issue });
  await assert.rejects(p.play(), /milestone 1, "Export", is planned and not built.*holds 100 already.*"base": "program\/abcd1234"/);
  assert.ok(!p.hub.calls.some((call) => call.startsWith("issue create")) && !p.history.journal.has("gh-sign-1"));
  assert.equal(p.runs.length, 0);
  assert.match(p.said().at(-1), /ended at milestone 1/);
});

test("the last failed gate is told to the architect and named on the issue, and its log reaches no call to GitHub", async () => {
  const p = product({ ci: "echo PRIVATE-diagnostic; exit 42" });
  const briefs = [];
  T3.agent = p.history.agent((_, { brief }) => {
    briefs.push(brief);
    return { outcome: "done", value: {
      done: true, note: "Export", coverage: [{ criterion: "gate", repo: "platform", file: "t3.json", line: 1 }],
    } };
  });
  await assert.rejects(p.play(), /PRIVATE-diagnostic/);
  assert.match(briefs[1], /PRIVATE-diagnostic/);
  assert.match(p.history.journal.get("goal-ci-3"), /PRIVATE-diagnostic/);
  assert.match(p.said().at(-1), /Final CI failed.*goal-ci-3.*run=abcd1234/);
  assert.ok(!p.hub.calls.some((call) => call.includes(dir) || call.includes("PRIVATE-diagnostic")));
});

test("a failed setup leaves no branch to report: the issue names the step and keeps its output private", async () => {
  const p = product();
  writeFileSync(join(p.project, "t3.json"), JSON.stringify({ scripts: [
    { name: "ci", command: "true" }, { name: "setup", command: "echo PRIVATE-setup; exit 1", runOnWorktreeCreate: true },
  ] }));
  git(p.project, "commit", "-qam", "setup");
  await assert.rejects(p.play(), /PRIVATE-setup/);
  assert.match(p.said().at(-1), /ended at milestone 1.*Setup failed.*\[setup\].*run=abcd1234/s);
  assert.equal(p.hub.pulls.length, 0);
  assert.ok(!p.hub.calls.some((call) => call.includes(dir) || call.includes("PRIVATE-setup")));
});

test("what only a person can say of a cut setup and of the last CI pauses the program, which goes on by the advice of the error", async (t) => {
  const p = product({ ci: "echo checked >> ../ci" });
  writeFileSync(join(p.project, "t3.json"), JSON.stringify({ scripts: [
    { name: "ci", command: "echo checked >> ../ci" }, { name: "setup", command: `rm -f made; test ! -e ../cut || { rm ../cut; echo half > made; ${CRASH}; }`, runOnWorktreeCreate: true },
  ] }));
  git(p.project, "commit", "-qam", "setup");
  git(p.project, "push", "-q", "origin", "HEAD");
  const worktree = join(dir, ".t3/worktrees", basename(p.project), "program-abcd1234");
  mkdirSync(dirname(worktree), { recursive: true });
  writeFileSync(join(worktree, "../cut"), "");
  const briefs = [];
  T3.agent = p.history.agent((name) => {
    briefs.push(name);
    return { outcome: "done", value: name.startsWith("completion") ? { gaps: [] }
      : { done: true, note: "Export", coverage: [{ criterion: "gate", repo: "platform", file: "t3.json", line: 1 }] } };
  });
  const advice = () => p.play().then(assert.fail, ({ message }) => message);
  const said = await advice();
  const [, key] = /was cut short, so its 1 uncommitted paths.* then run t3 workflow resume abcd1234\. If all of it belongs to the run, first run t3 workflow store set '(\S+)' true$/.exec(said) ?? assert.fail(said);
  assert.ok(!p.history.journal.has("setup") && !p.said().some((body) => body.includes("ended at milestone")));
  records.set(key, true);
  const { on } = commands;
  t.after(() => { commands.on = null; });
  let late = true;
  const logs = join(runFiles(run.id), "ci", "platform");
  rmSync(logs, { recursive: true, force: true }); // those of other tests
  commands.on = (file, args, options) => {
    if (late && file === "git" && args.includes("--porcelain=v2") && existsSync(logs)) {
      const log = readdirSync(logs).map((folder) => join(logs, folder, "ci.log")).find((path) => existsSync(`${path}.ended`));
      if (log) {
        const then = new Date(Date.now() - 6000);
        utimesSync(`${log}.ended`, then, then);
        writeFileSync(join(worktree, "notes"), "mine");
        late = false;
      }
    }
    return on(file, args, options);
  };
  assert.match(await advice(), /A script in \S+ ended at \S+, and notes there is newer\. Move your work away, then run t3 workflow resume abcd1234$/);
  assert.match(await advice(), /Expected a clean program\/abcd1234 in .*\. Move your work away, then run t3 workflow resume abcd1234$/);
  assert.deepEqual([briefs, readFileSync(join(worktree, "notes"), "utf8")], [["milestone-1"], "mine"]);
  rmSync(join(worktree, "notes"));
  assert.equal((await p.play()).note.split("\n")[0], "Export");
  assert.deepEqual(briefs, ["milestone-1", "completion-1"]);
});

test("a project whose laws Engineering Principles refuses to give a session ends the program before its first one", async () => {
  const p = product();
  T3.agent = p.history.agent((name) => assert.fail(`started ${name}`));
  const asked = [];
  commands.on = (file, args) => {
    if (file === "claude") return JSON.stringify([{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }]);
    if (file === "python3") return asked.push(args[args.indexOf("--check-preset") + 1]), refused("PRIVATE-law is missing");
  };
  await assert.rejects(p.play(), /Engineering Principles refuses a session with the preset coder.*PRIVATE-law is missing/);
  assert.deepEqual(asked, ["coder", "coder"]); // a read that failed is repeated once
  assert.match(p.said().at(-1), /Engineering Principles refuses a session\. Inspect \[laws\]/);
  assert.ok(!p.hub.calls.join("\n").includes("PRIVATE-law"));
});

test("a run started for another milestone than the one GitHub shows says so on the issue and in T3, and stops", async () => {
  const p = product();
  const { step } = T3;
  T3.step = fakeStep((name, options, body) => name !== "resume" ? step(name, options, body) : Effect.succeed({ outcome: "done", value: {
    milestone: 1, attempt: 1, report: null, again: null, repos: {}, heads: {},
  } }));
  const next = { thread: "owner", program: run.id, chain: { first: run.id, milestone: 2, report: "" } };
  p.runs.push({ id: "late", workflow: "program", key: successorKey(run.id, 2, run.id), status: "running", endedAt: null });
  startedBy(run.id, p.runs[0]);
  await assert.rejects(p.play(next, { id: "late" }), /GitHub shows the program at milestone 1, and this run was started for milestone 2/);
  assert.match(p.said().at(-1), /^## The program cannot go on\n\nRecovery failed\. Inspect .*<!-- t3 program abcd1234 refused late -->$/s);
  assert.match(records.get("notifications/owner/late/notify"), /cannot go on: GitHub shows the program at milestone 1/);
});

test("the report of a milestone counts the usage without a credential that the count printed", async (t) => {
  const p = product();
  const on = commands.on;
  process.env.NPM_TOKEN = "synthetic-usage";
  t.after(() => { delete process.env.NPM_TOKEN; });
  commands.on = (file, args, opts) => file === "node" ? "Usage " + process.env.NPM_TOKEN : on(file, args, opts);
  await assert.rejects(p.play({ milestones: 1 }), /limit of milestones/);
  const has = x => JSON.stringify(x).includes(process.env.NPM_TOKEN);
  assert.deepEqual([has(p.history.journal.get("usage-1")), has(p.said())], [false, false]);
});

test("a change beside a setup script that failed is a question to the person, which pauses the program with the failure", async (t) => {
  const p = product();
  writeFileSync(join(p.project, "t3.json"), JSON.stringify({scripts:[
    {name:"ci",command:"true"}, {name:"setup",command:"exit 9",runOnWorktreeCreate:true}
  ]}));
  git(p.project, "commit", "-qam", "setup");
  const old = commands.on;
  t.after(() => { commands.on = old; });
  let checked = false;
  commands.on = (file,args,opts) => {
    if (!checked && file === "git" && args.includes("--porcelain=v2") && opts.cwd !== p.project) {
      const trace = join(git(opts.cwd, "rev-parse", "--absolute-git-dir"), "t3-setup-script.ended");
      if (existsSync(trace)) {
        checked = true;
        const then = new Date(Date.now()-6000);
        utimesSync(trace,then,then);
        writeFileSync(join(opts.cwd,"notes"),"mine");
      }
    }
    return old(file,args,opts);
  };
  const err = await p.play().then(assert.fail, e => e.message);
  assert.equal(checked,true);
  assert.match(err, /setup in \S+ exited 9: [^]*changed while its setup waited/);
  assert.equal(p.history.journal.has("setup"),false);
});

test("a file that the setup leaves pauses the program after the word of the person as well, until the file is gone", async () => {
  const p = product();
  const worktree = join(dir, ".t3/worktrees", basename(p.project), "program-abcd1234");
  mkdirSync(dirname(worktree), { recursive: true });
  writeFileSync(join(worktree, "../cut"), "");
  writeFileSync(join(p.project, "t3.json"), JSON.stringify({ scripts: [
    { name: "ci", command: "true" }, { name: "setup", command: `test ! -e ../cut || { rm ../cut; echo data > generated; ${CRASH}; }`, runOnWorktreeCreate: true },
  ] }));
  git(p.project, "commit", "-qam", "setup");
  const failing = () => p.play({ milestones: 1 }).then(assert.fail, ({ message }) => message);
  records.set(/store set '([^']+)' true$/.exec(await failing())[1], true);
  assert.match(await failing(), /^Uncommitted changes on program\/abcd1234 in \S+, .* then run t3 workflow resume abcd1234\. If a script of the setup makes them/);
  assert.ok(!p.history.journal.has("setup") && !p.said().some((body) => body.includes("Setup failed")));
  rmSync(join(worktree, "generated"));
  assert.match(await failing(), /limit of milestones/);
});

test("a commit that somebody makes during the setup is no new start for the program, however often the step runs again", async (t) => {
  const p = product();
  const path = join(dir, ".t3/worktrees", basename(p.project), "program-abcd1234");
  writeFileSync(join(p.project, "t3.json"), JSON.stringify({ scripts: [
    { name: "ci", command: "true" }, { name: "setup", command: "echo setup >> ../ran", runOnWorktreeCreate: true },
  ] }));
  git(p.project, "commit", "-qam", "setup");
  const { on } = commands;
  t.after(() => { commands.on = on; });
  commands.on = (file, args, options) => {
    if (file === "git" && args.includes("--porcelain=v2") && options.cwd === path && existsSync(join(git(path, "rev-parse", "--absolute-git-dir"), "t3-setup-script.ended"))) {
      commands.on = on;
      git(path, "commit", "--allow-empty", "-qm", "personal");
    }
    return on(file, args, options);
  };
  const again = () => p.play({ milestones: 1 }).then(assert.fail, ({ message }) => message);
  assert.match(await again(), /^Expected program\/abcd1234 in \S+ at \w+, found .*Move your work away, then run t3 workflow resume abcd1234/);
  assert.match(await again(), /^program\/abcd1234 in \S+ moved from \w+ to \w+ while .*Move it back to \w+, then run t3 workflow resume abcd1234\./);
  assert.ok(!p.history.journal.has("setup"));
  git(path, "reset", "-q", "--soft", "HEAD~");
  assert.match(await again(), /limit of milestones/);
  assert.doesNotMatch(git(p.origin, "log", "--format=%s", branch), /personal/);
});

test("a setup that rewrites the list of scripts can be accepted, and the program then waits until the file is as committed", async () => {
  const p = product();
  const path = join(dir, ".t3/worktrees", basename(p.project), "program-abcd1234");
  writeFileSync(join(p.project, "t3.json"), JSON.stringify({ scripts: [
    { name: "ci", command: "true" }, { name: "setup", command: `test -e ../once || { touch ../once; echo >> t3.json; ${CRASH}; }`, runOnWorktreeCreate: true },
  ] }));
  git(p.project, "commit", "-qam", "setup");
  const again = () => p.play({ milestones: 1 }).then(assert.fail, ({ message }) => message);
  records.set(/store set '([^']+)' true$/.exec(await again())[1], true);
  assert.match(await again(), /^Uncommitted changes on program\/abcd1234 .* then run t3 workflow resume abcd1234/);
  assert.ok(!p.history.journal.has("setup"));
  git(path, "restore", "t3.json");
  assert.match(await again(), /limit of milestones/);
});

const placeOf = (p) => join(dir, ".t3/worktrees", basename(p.project), "program-abcd1234");
const tried = (p) => p.play({ milestones: 1 }).then(assert.fail, ({ message }) => message);
for (const [what, change, undo, asks] of [
  ["commits", (place) => git(place, "commit", "--allow-empty", "-qm", "personal"), (place) => git(place, "reset", "-q", "--hard", "HEAD~"), /moved from \w+ to \w+ while the run prepared its checkouts\. Move it back/],
  ["switches the branch", (place) => git(place, "switch", "-qc", "personal"), (place) => git(place, "switch", "-q", branch), /^Unexpected branch personal in .*\. Switch back,/],
  ["puts another worktree there", (place, { project }) => (git(project, "worktree", "remove", place), git(project, "worktree", "add", "-q", place, branch)),
    (place, { project }) => git(project, "worktree", "remove", place), /was not created by program\/abcd1234\. Put that worktree back/],
  ["moves the worktree away", (place) => renameSync(place, `${place}.away`), (place) => renameSync(`${place}.away`, place), /^Missing worktree \S+\. Put it back there\./],
  ["deletes the worktree", (place) => rmSync(place, { recursive: true }), (_place, _p, said) => execFileSync("sh", ["-c", /for good, run (git .*'), then run t3 workflow resume abcd1234$/.exec(said)[1]], { stdio: "pipe" }), /^Missing worktree/],
]) test(`a program that paused in its setup and finds that somebody ${what} asks them, and goes on from its first commit`, async () => {
  const p = product();
  writeFileSync(join(p.project, "t3.json"), JSON.stringify({ scripts: [
    { name: "ci", command: "true" }, { name: "setup", command: "test -e ../once || touch ../once generated", runOnWorktreeCreate: true },
  ] }));
  rmSync(join(dirname(placeOf(p)), "once"), { force: true });
  git(p.project, "commit", "-qam", "setup");
  assert.match(await tried(p), /^Uncommitted changes/);
  rmSync(join(placeOf(p), "generated"));
  change(placeOf(p), p);
  const said = await tried(p);
  assert.match(said, asks);
  assert.match(said, /then run t3 workflow resume abcd1234/i);
  assert.equal(await tried(p), said);
  assert.ok(!p.history.journal.has("setup"));
  undo(placeOf(p), p, said);
  assert.match(await tried(p), /limit of milestones/);
  assert.doesNotMatch(git(p.origin, "log", "--format=%s", branch), /personal/);
  await program.onEnd(p.input, { id: run.id, outcome: "completed" }).run();
  assert.deepEqual([...records.keys()].filter((key) => key.startsWith("setup/")), []);
});

test("a gate that somebody edits right behind the last look of the setup pauses the program", async () => {
  const p = product();
  const { on } = commands;
  let switched = false;
  commands.on = (file, args, options) => {
    switched ||= file === "sh" && args.includes("checkout");
    if (!switched || file !== "git" || !args.includes("--porcelain=v2") || options.cwd !== placeOf(p)) return on(file, args, options);
    commands.on = on;
    const status = git(placeOf(p), ...args);
    writeFileSync(join(placeOf(p), "t3.json"), "mine");
    return status;
  };
  assert.match(await tried(p), /^Expected a clean program\/abcd1234 in .*\. Move your work away, then run t3 workflow resume abcd1234$/);
  assert.ok(!p.history.journal.has("setup"));
  git(placeOf(p), "restore", "t3.json");
  assert.match(await tried(p), /limit of milestones/);
});

test("a commit that spoils the laws of the program right behind its setup waits for whoever made it", async (t) => {
  const p = product();
  const { step } = T3;
  t.after(() => { T3.step = step; });
  beforeStep("laws", () => {
    T3.step = step;
    git(placeOf(p), "commit", "--allow-empty", "-qm", "personal");
    commands.on = (file) => file === "claude" ? [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }] : file === "python3" ? refused("invalid laws") : undefined;
  });
  assert.match(await tried(p), /^Expected a clean program\/abcd1234 in \S+ at \w+, found .*Move your work away, then run t3 workflow resume abcd1234$/);
  assert.ok(!p.history.journal.has("laws"));
});

test("a person who moves an overwritten roadmap away lets the program go on, and the architect hears of its loss", async (t) => {
  const p = product();
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const roadmap = join(placeOf(p), "ROADMAP.md");
  const briefs = [];
  T3.agent = p.history.agent((name, { brief }) => {
    briefs.push([name, brief]);
    if (name === "milestone-1") writeFileSync(roadmap, "draft");
    return { outcome: "done", value: { done: false, title: "Export", task: "Export", note: "" } };
  });
  beforeStep("plan-files-1", () => {
    T3.step = step;
    writeFileSync(roadmap, "mine");
  });
  assert.match(await tried(p), /changed since\. Move your work away, then run t3 workflow resume abcd1234\. If all of it/);
  renameSync(roadmap, join(dir, "saved"));
  // The words of the architect are gone for good, and only a person can say that the program goes on without them.
  const [, key] = /with 0 uncommitted paths\. Put the files of the run back, .*without them, first run t3 workflow store set '([^']+)' true$/.exec(await tried(p));
  records.set(key, true);
  assert.match(await tried(p), /limit of milestones/);
  assert.equal(readFileSync(join(dir, "saved"), "utf8"), "mine");
  assert.match(briefs.find(([name]) => name === "milestone-2")[1], /Your last session left 1 uncommitted paths in \S+, and 0 of them are there now/);
});
