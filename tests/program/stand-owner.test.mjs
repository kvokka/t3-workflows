// What of a milestone's stand goes to the owner, and what is merged or dropped without a question.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { GATE } from "../support/repos.mjs";
import { commands, git, records, refused } from "../support/runtime.mjs";
import { ISSUE, PROGRAM, scenarios, stand, states, UP, URL } from "../support/stand.mjs";

const all = { e2e: { write: "Check the CSV", run: { mode: "all" } } };
const choices = (spec) => spec.choices.map((x) => x.value);

test("a stopped writer keeps its commit for the owner's decision, and is no failure of the stand", async (t) => {
  const s = stand(t);
  const before = s.merged();
  const plan = { e2e: { write: "Check the CSV", run: { mode: "none" } } };
  s.loops = { "e2e-write-1": () => (s.commit("unfinished", "work"), false) };
  const at = s.milestone(1, plan);
  const end = await s.check(at);
  assert.equal(end.stored.disposition, "stopped");
  assert.equal(end.stored.repos[0].head, s.git("rev-parse", "HEAD"));
  assert.equal(end.failed, false);
  assert.deepEqual(end.deferred, plan);
  const settled = await s.settle(at, end, (spec) => {
    assert.deepEqual(choices(spec), ["merge", "drop", "stop"]);
    return "drop";
  });
  assert.equal(settled.choice, "drop");
  assert.equal(s.merged(), before);
  assert.equal(s.git("show", `${at.stored.branch}:unfinished`), "work");
});

for (const failed of ["e2e-write-1", "e2e-fix-1-1", "stand-fix-1-1"]) {
  test(`a milestone with uncommitted work is never offered for merge once ${failed} stopped`, async (t) => {
    const s = stand(t);
    const before = s.merged();
    const pending = join(s.root, "pending");
    s.loops = { "e2e-write-1": () => true, [failed]: () => (writeFileSync(pending, "work"), false) };
    const at = s.milestone(1, all, { ...UP, "stand:up": failed === "stand-fix-1-1" ? "false" : "true", "stand:e2e": "false" });
    const end = await s.check(at);
    assert.equal(end.stored.disposition, "stopped");
    assert.ok(end.shown);
    const settled = await s.settle(at, end, (spec, _, details) => {
      assert.deepEqual(choices(spec), ["drop", "stop"]);
      assert.match(details, /1 uncommitted paths/);
      return "merge";
    });
    assert.equal(settled.choice, "stop");
    assert.equal(s.merged(), before);
    assert.equal(s.git("stash", "list"), "");
    assert.equal(readFileSync(pending, "utf8"), "work");
  });
}

test("a milestone whose repair wrote the commits of its tests anew and stopped goes to the owner, who can drop it", async (t) => {
  const s = stand(t);
  s.loops = { "e2e-write-1": () => (s.commit("tests.js", "one"), true), "e2e-fix-1-1": () => (s.git("commit", "-q", "--amend", "-m", "test: another one"), false) };
  const at = s.milestone(1, all, { ...UP, "stand:e2e": "false" });
  const end = await s.check(at);
  assert.deepEqual([end.stored.disposition, end.stored.repos[0].head], ["stopped", s.git("rev-parse", "HEAD")]);
  assert.equal((await s.settle(at, end, (spec) => (assert.ok(choices(spec).includes("drop")), "drop"))).choice, "drop");
  assert.deepEqual([s.git("branch", "--show-current"), s.git("log", "-1", "--format=%s", at.stored.branch)], [PROGRAM, "test: another one"]);
});

for (const [what, file, text, says] of [
  ["a map that nobody can read", "engineering/platform.toml", "[repos", /platform\.toml/],
  ["no check task", "tasks.toml", "", /check task/],
]) test(`a milestone that passed and leaves ${what} is never offered for merge`, async (t) => {
  const s = stand(t);
  const before = s.merged();
  const at = s.milestone(1, {});
  at.stored.repos[0].head = s.commit(file, text);
  const settled = await s.settle(at, await s.check(at), (spec, _, details) => {
    assert.deepEqual(choices(spec), ["again", "drop", "stop"]);
    assert.match(spec.why, /no milestone can start from the commits of milestone 1/);
    assert.match(spec.facts.join("\n"), /A merge requires the goal, a usable map/);
    assert.match(details, says);
    return "drop";
  });
  assert.deepEqual([settled.choice, s.merged()], ["drop", before]);
});

test("a milestone that begins to ignore the output of its own stand is merged without a question, and the output stays", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, { qa: scenarios }, { ...UP, "stand:up": "mkdir -p dist && echo built >dist/output" });
  at.stored.repos[0].head = s.commit(".gitignore", "dist/\n");
  assert.equal((await s.settle(at, await s.check(at))).choice, "merge");
  assert.deepEqual([s.git("branch", "--show-current"), s.merged(), readFileSync(join(s.root, "dist/output"), "utf8")], [PROGRAM, at.stored.repos[0].head, "built\n"]);
});

test("a merge counts only once the hook of its checkout has passed", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, {}, UP);
  const hook = join(s.dir, "hooks/post-checkout");
  mkdirSync(join(s.dir, "hooks"));
  writeFileSync(hook, "#!/bin/sh\necho failed >&2\nexit 9\n", { mode: 0o755 });
  s.git("config", "core.hooksPath", join(s.dir, "hooks"));
  const go = async () => (s.restart(), (await s.settle(at, await s.check(at))).choice);
  for (let i = 0; i < 2; i++) await assert.rejects(go(), /git switch program\/p in \S+ exited \d: .*failed/s);
  assert.equal(git(`${s.root}.git`, "rev-parse", PROGRAM), git(s.root, "rev-parse", `${PROGRAM}~`));
  writeFileSync(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  assert.equal(await go(), "merge");
});

// A milestone whose `script` ends with 75 until the file `ready` is there. `ask` settles it, and checks what the owner
// is asked meanwhile. `retry` goes on after their answer.
const lacking = (t, script, plan = all) => {
  const s = stand(t);
  const ready = join(s.dir, "ready");
  const needs = "Grant test access at https://example.org/settings";
  s.loops = { "e2e-write-1": () => true };
  const at = s.milestone(1, plan, { ...UP, "stand:build": "exit 1", "stand:up": "echo private-login", "stand:e2e": "true",
    [script.replace("stack-", "stand:")]: `test -e '${ready}' || { echo '${needs}' >&2; exit 75; }` });
  const before = s.merged();
  const ask = async (end, choice, round = 0) => {
    let asked = 0;
    const settled = await s.settle(at, end, (spec, name, details) => {
      asked++;
      assert.ok(!records.has("stands/run1/p-m1"));
      assert.equal(name, `owner-merge-1${round ? `-again${round}` : ""}`);
      assert.deepEqual(choices(spec), ["again", "stop"]);
      assert.ok(spec.why.includes(`\`${script}\` exited 75`));
      const facts = spec.facts.join("\n");
      assert.ok(facts.includes(at.stored.repos[0].head));
      assert.ok(details.includes(needs) && !facts.includes(needs) && !facts.includes("private-login"));
      return choice;
    }, { round });
    assert.equal(asked, 1);
    assert.equal(settled.choice, choice ?? "stop");
    assert.equal(s.merged(), before);
    return settled;
  };
  return { s, at, ready, ask, retry: (end, { pinned }) => s.check(at, null, { ...end.next, pinned }) };
};

for (const script of ["stack-build", "stack-e2e"]) {
  test(`a prerequisite ${script} lacks goes to the owner at its first failure, and is checked again on the same commits`, async (t) => {
    const { s, at, ready, ask, retry } = lacking(t, script);
    const first = await s.check(at);
    if (script === "stack-build") {
      assert.deepEqual(s.started, {});
      assert.ok(!s.journal.has("stand-up-1-1"));
    }
    const answered = await ask(first, "again");
    writeFileSync(ready, "");
    const end = await retry(first, answered);
    assert.deepEqual([end.failed, end.blocked, end.next.reworks], [false, null, 0]);
    assert.deepEqual(end.stored.repos, at.stored.repos);
    assert.deepEqual(Object.keys(s.started), ["e2e-write-1"]);
    assert.equal((await s.settle(at, end, undefined, { round: 1 })).choice, "merge");
    assert.equal(s.merged(), at.stored.repos[0].head);
  });
}

for (const script of ["stack-build", "stack-up"]) {
  test(`a build that did not pass is the owner's to judge also where ${script} lacks a prerequisite, which they can supply first`, async (t) => {
    const { s, at, ready, retry } = lacking(t, script, { qa: scenarios });
    at.stored.disposition = "stopped";
    const asked = async (end, round, choice) => {
      let shown;
      const settled = await s.settle(at, end, (spec, name, details) => { shown = { name, choices: choices(spec), facts: spec.facts.join("\n"), details }; return choice; }, { round });
      return { ...shown, settled };
    };
    const first = await s.check(at);
    const one = await asked(first, 0, "again");
    assert.deepEqual([one.name, one.choices, one.settled], ["owner-merge-1", ["again", "merge", "drop", "stop"], { choice: "again", pinned: false }]);
    assert.ok(one.facts.includes(`\`${script}\` exited 75`) && !one.facts.includes("Grant test access"));
    assert.match(one.details, /## Prerequisite\n\nGrant test access at/);
    assert.ok(!records.has("stands/run1/p-m1"));
    writeFileSync(ready, "");
    const two = await asked(await retry(first, one.settled), 1, "drop");
    assert.deepEqual([two.name, two.choices, two.settled.choice], ["owner-merge-1-again1", ["merge", "drop", "stop"], "drop"]);
    assert.doesNotMatch(two.details, /Prerequisite/);
  });
}

for (const left of ["no file", "an empty file"]) test(`a milestone that leaves ${left} of the goal before the program has reached it is merged only once the goal is back`, async (t) => {
  const s = stand(t);
  s.commit("PRD.md", "# Export and import");
  const at = s.milestone(1, {});
  at.c.input.goal = "PRD.md";
  if (left === "no file") s.git("rm", "-q", "PRD.md");
  else writeFileSync(join(s.root, "PRD.md"), "\n");
  s.git("commit", "-qam", "docs: done");
  at.stored.repos[0].head = s.git("rev-parse", "HEAD");
  const end = await s.check(at);
  const { choice } = await s.settle(at, end, (spec, _, details) => (assert.match(details, /PRD\.md has no text at \w+, and the program has not reached that goal/), "again"));
  assert.equal(choice, "again");
  s.restart();
  s.git("revert", "--no-edit", "HEAD");
  const mended = await s.check({ c: at.c, stored: end.stored }, undefined, end.next);
  s.restart();
  assert.equal((await s.settle(at, mended, () => "merge", { round: 1 })).choice, "merge");
  assert.equal(s.git("show", `${PROGRAM}:PRD.md`), "# Export and import");
});

test("a milestone of a program whose branch had lost the goal before is merged only once the goal is back", async (t) => {
  const s = stand(t);
  const start = s.commit("PRD.md", "# Export and import");
  s.git("rm", "-q", "PRD.md");
  s.git("commit", "-qm", "docs: move the goal");
  const at = s.milestone(1, {});
  Object.assign(at.c, { input: { ...at.c.input, goal: "PRD.md" }, setup: { ...at.c.setup, bases: { platform: start } } });
  const end = await s.check(at);
  assert.equal((await s.settle(at, end, (spec, _, details) => (assert.match(details, /PRD\.md has no text at \w+/), "again"))).choice, "again");
  s.restart();
  s.git("restore", "--source", start, "--", "PRD.md");
  s.git("add", "PRD.md");
  s.git("commit", "-qm", "docs: put the goal back");
  const mended = await s.check({ c: at.c, stored: end.stored }, undefined, end.next);
  s.restart();
  assert.equal((await s.settle(at, mended, () => "merge", { round: 1 })).choice, "merge");
});

test("a milestone that leaves a link in the place of the roadmap is not offered for merge, since no other one could start", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, {});
  s.commit("docs/ROADMAP.md", "# Plan");
  symlinkSync("docs/ROADMAP.md", join(s.root, "ROADMAP.md"));
  s.git("add", "ROADMAP.md");
  s.git("commit", "-qm", "docs: move the plan");
  at.stored.repos[0].head = s.git("rev-parse", "HEAD");
  const { choice } = await s.settle(at, await s.check(at), (spec, _, details) => {
    assert.deepEqual(choices(spec), ["again", "drop", "stop"]);
    assert.match(details, /The plan needs a regular file inside the repository/);
    return "drop";
  });
  assert.equal(choice, "drop");
});

test("a build that stopped with commits that no milestone can start from goes on with those that the owner has mended, and they decide on it", async (t) => {
  for (const members of [[], ["api"]]) {
    const s = stand(t, { members });
    const at = s.milestone(1, {});
    at.stored.disposition = "stopped";
    at.stored.repos[0].head = s.commit("tasks.toml", "");
    const end = await s.check(at);
    assert.equal((await s.settle(at, end, (spec) => (assert.deepEqual(choices(spec), ["again", "drop", "stop"]), "again"))).choice, "again");
    s.restart();
    const mended = s.commit("tasks.toml", GATE);
    const again = await s.check({ c: at.c, stored: end.stored }, undefined, end.next);
    assert.deepEqual([again.stored.disposition, again.stored.repos[0].head], ["stopped", mended]);
    s.restart();
    const { choice } = await s.settle(at, again, (spec) => {
      assert.deepEqual(choices(spec), ["merge", "drop", "stop"]);
      assert.match(spec.facts.join("\n"), new RegExp(`platform: \\w+ → ${mended}`));
      return "merge";
    }, { round: 1 });
    assert.equal(choice, "merge");
    assert.equal(s.merged(), mended);
  }
});

test("a repair after the word of the owner that lacks something waits for the rest of it, and a stand starts only from commits that can start a milestone", async (t) => {
  const s = stand(t);
  const at = s.milestone(2, all);
  s.loops = { "e2e-write-2": () => (s.commit("tests.js", "one"), true) };
  const end = await s.check(at);
  assert.match(end.blocked, /no task `stand:up`/);
  s.restart();
  const scripts = { check: "true", "stand:up": "true", "stand:e2e": "true" };
  s.scripts(scripts);
  const again = () => (s.restart(), s.check({ c: at.c, stored: end.stored }, undefined, end.next));
  await assert.rejects(again(), /The program can't take milestone\/p-m2: .*stand:up and stand:down must be defined together\. Commit there what it lacks/);
  s.scripts({ ...scripts, "stand:down": "true" });
  const { failed, blocked, stored } = await again();
  assert.deepEqual([failed, blocked, stored.repos[0].head], [false, null, s.git("rev-parse", "HEAD")]);
});

test("a prerequisite that commits without a CI command lack too is no question with a retry", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, all, { ...UP, "stand:up": "exit 75" });
  s.loops = { "e2e-write-1": () => (s.scripts({ ...UP, "stand:up": "exit 75" }), true) };
  const end = await s.check(at);
  const settled = await s.settle(at, end, (spec) => {
    assert.deepEqual(choices(spec), ["again", "drop", "stop"]);
    assert.doesNotMatch(spec.why, /milestone 0/);
    return "drop";
  });
  assert.equal(settled.choice, "drop");
});

test("a commit made while the owner supplies a prerequisite stops the retry before the stand starts", async (t) => {
  const { s, at, ask, retry } = lacking(t, "stack-up");
  const first = await s.check(at);
  const answered = await ask(first, "again");
  s.commit("unexpected", "new commit while waiting");
  await assert.rejects(retry(first, answered), /Expected a clean milestone/);
  assert.ok(!s.journal.has("stack-1-2"));
});

test("a commit made after the retry configured its stand stops it too", async (t) => {
  const { s, at, ask, retry } = lacking(t, "stack-up");
  const first = await s.check(at);
  const answered = await ask(first, "again");
  s.before["stand-up-1-2"] = () => s.commit("moved", "changed since the stand was configured");
  await assert.rejects(retry(first, answered), /Expected a clean milestone/);
  assert.ok(!records.has("stands/run1/p-m1"));
});

test("a preview for the owner that lacks a prerequisite asks for it, and a question they withdraw ends the program", async (t) => {
  const { s, at, ask, retry } = lacking(t, "stack-up", {});
  at.c.input.autoMerge = false;
  const first = await s.check(at);
  const second = await retry(first, await ask(first, "again"));
  await ask(second, null, 1);
});

test("after `again` the owner's commits on the milestone need a decision on their exact diff, and a commit after it stops the merge", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, { qa: scenarios }, UP);
  const program = s.merged();
  const before = at.stored.repos[0].head;
  const repair = s.commit("manual", "owner repair");
  const end = await s.check(at, null, { k: 1, writer: null, reworks: 0 });
  assert.deepEqual([end.failed, end.blocked], [false, null]);
  await assert.rejects(s.settle(at, end, (spec, name) => {
    assert.equal(name, "owner-merge-1-again1");
    assert.ok(spec.facts.join("\n").includes(`platform: ${before} → ${repair}`));
    s.commit("later", "after the owner saw the diff");
    return "merge";
  }, { round: 1 }), /expected milestone.*found/);
  assert.equal(s.merged(), program);
});

for (const choice of ["drop", "merge"]) {
  test(`${choice === "drop" ? "the owner's drop" : "an automatic merge"} cannot hand off a stand that does not stop`, async (t) => {
    const s = stand(t);
    const program = s.merged();
    const calls = join(s.dir, "calls");
    const at = s.milestone(1, { qa: scenarios }, { "stand:up": `echo up >> '${calls}'`, "stand:down": `echo down >> '${calls}'; exit 3` });
    at.c.input.autoMerge = choice === "merge";
    const end = await s.check(at);
    await assert.rejects(s.settle(at, end, choice === "drop" ? () => "drop" : undefined), /did not stop: .* exited 3/);
    assert.equal(readFileSync(calls, "utf8"), "up\ndown\ndown\n");
    assert.equal(s.git("branch", "--show-current"), end.stored.branch);
    assert.equal(s.merged(), program);
    assert.equal(s.hub.issues.get(at.c.ticket).state, "OPEN");
    assert.ok(records.has("stands/run1/p-m1"));
  });
}

// Milestone `n` checked with these checks of QA, and settled.
const settled = async (s, n, checks, answer, { plan = { qa: scenarios }, scripts = UP, rest = "a part" } = {}) => {
  const at = s.milestone(n, plan, { ...scripts, "stand:e2e": "true" });
  at.stored.rest = rest;
  s.qa = checks;
  const end = await s.check(at);
  return { at, end, issue: s.hub.issues.get(at.c.ticket), ...await s.settle(at, end, answer) };
};

test("the first milestone that falls on its stand is merged unasked, with what its stand showed in the report", async (t) => {
  const s = stand(t, { members: ["api"] });
  // The milestone before it was closed by hand: it did not fall.
  s.hub.issue(`${URL}/issues/2`, { parent: ISSUE, viewerDidAuthor: true, body: "<!-- t3 program p m1 -->", state: "CLOSED", stateReason: "NOT_PLANNED" });
  const once = join(s.dir, "once");
  const { at, end, issue, choice, report } = await settled(s, 2, states("fail"), undefined,
    { scripts: { ...UP, "stand:down": `test -e '${once}' || { touch '${once}'; exit 3; }` } });
  for (const place of [`${PROGRAM}..HEAD`, s.root, s.repos.api]) assert.ok(s.briefs["qa-2-1"].includes(place), place);
  assert.equal(choice, "merge");
  for (const { path, head } of at.stored.repos)
    for (const cwd of [path, `${path}.git`]) assert.equal(git(cwd, "rev-parse", PROGRAM), head);
  assert.equal(issue.stateReason, "COMPLETED");
  assert.match(at.c.heads.at(-1), /Cleanup succeeded on retry/);
  assert.ok(!records.has("stands/run2/p-m2"));
  assert.deepEqual(end.deferred, { qa: scenarios });
  assert.match(report, /^Milestone 2, "Export": its outcome\. It is merged[^]*left out[^]*a part[^]*What its stand showed:[^]*falls short[^]*did not stop/);
});

test("the second milestone in a row to fall on its stand goes to the owner, whose drop closes it as not planned", async (t) => {
  const s = stand(t);
  await settled(s, 1, states("fail"));
  const program = s.merged();
  const { issue, choice, report } = await settled(s, 2, [], (spec, name) => {
    assert.equal(name, "owner-merge-2");
    assert.deepEqual(choices(spec), ["again", "merge", "drop", "stop"]);
    assert.match(spec.why, /could not be checked: QA gave no result[^]*The stand of milestone 1/);
    return { choice: "drop", reason: "not worth it" };
  });
  assert.equal(choice, "drop");
  assert.match(report, /The owner dropped it[^]*The owner said: not worth it/);
  assert.doesNotMatch(report, /a part/);
  assert.deepEqual([issue.stateReason, s.merged()], ["NOT_PLANNED", program]);
});

test("a milestone that holds in between starts the count anew, and the checks that passed are owed no more", async (t) => {
  const s = stand(t);
  await settled(s, 1, states("fail"));
  assert.equal((await settled(s, 2, states("pass"))).choice, "merge");
  const csv = { id: "csv", action: "Download the CSV" };
  const { end, choice } = await settled(s, 3, [...states("pass"), { ...states("blocked")[0], id: "csv" }], undefined,
    { plan: { qa: [...scenarios, csv], e2e: { write: "", run: { mode: "all" } } } });
  assert.equal(choice, "merge");
  assert.match(end.blocked, /could not complete all planned checks/);
  assert.deepEqual(end.deferred, { qa: [csv] });
});

for (const choice of ["merge", "drop"]) test(`a ${choice} waits, with everything where it is, while another checkout has the program's branch`, async (t) => {
  const s = stand(t);
  const at = s.milestone(1, {});
  if (choice === "drop") writeFileSync(join(s.root, "draft"), "work"), at.stored.disposition = "stopped";
  const theirs = join(s.dir, "theirs"), before = s.merged();
  s.git("worktree", "add", "-q", theirs, PROGRAM);
  const end = await s.check(at);
  const go = async () => (s.restart(), (await s.settle(at, end, () => choice)).choice);
  await assert.rejects(go(), /theirs has program\/p, and the run works on that in \S+shop\. Switch that checkout to another branch, then (?:resume the run|run t3 workflow resume run1)/);
  assert.deepEqual([s.git("branch", "--show-current"), s.merged(), s.git("stash", "list")], [at.stored.branch, before, ""]);
  git(theirs, "switch", "-q", "--detach");
  assert.equal(await go(), choice);
  assert.equal(s.git("branch", "--show-current"), PROGRAM);
});

test("a drop goes on after a stop between the stash of a session's work and the switch home", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, all, UP);
  s.loops["e2e-write-1"] = () => (writeFileSync(join(s.root, "pending"), "work"), false);
  const drop = async () => (s.restart(), (await s.settle(at, await s.check(at), () => "drop")).choice);
  commands.on = (file, args) => file === "sh" && args.some((arg) => arg.includes("t3-switch")) ? refused("restart") : undefined;
  await assert.rejects(drop(), /restart/);
  commands.on = null;
  const saved = s.git("rev-parse", "stash");
  assert.equal(s.git("show", "stash^3:pending"), "work");
  assert.equal(s.git("branch", "--show-current"), at.stored.branch);
  assert.equal(await drop(), "drop");
  assert.equal(s.git("branch", "--show-current"), PROGRAM);
  assert.equal(s.git("rev-parse", "stash"), saved);
});

test("a drop goes on after the commit that its error asks for, which stays on the branch with the rest of the work", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, all, UP);
  s.loops["e2e-write-1"] = () => {
    writeFileSync(join(s.root, ".gitattributes"), "*.txt text eol=lf\n");
    writeFileSync(join(s.root, "draft.txt"), "work\n");
    return false;
  };
  const drop = async () => (s.restart(), (await s.settle(at, await s.check(at), () => "drop")).choice);
  await assert.rejects(drop(), /No stash can keep \.gitattributes in \S+ and bring it back, since .*\. Commit it, then resume the run/);
  // The branch keeps the work of the builds in any case.
  const head = s.git("rev-parse", "HEAD");
  s.git("reset", "-q", "HEAD~");
  await assert.rejects(drop(), new RegExp(`platform: expected ${at.stored.branch} at ${head} or a later commit, found \\w+\\. Move that branch back, then resume the run`));
  s.git("reset", "-q", head);
  s.git("add", ".gitattributes");
  s.git("commit", "-qm", "chore: keep rules");
  assert.equal(await drop(), "drop");
  assert.deepEqual([s.git("branch", "--show-current"), s.git("show", "stash^3:draft.txt"), s.git("show", `${at.stored.branch}:.gitattributes`)], [PROGRAM, "work", "*.txt text eol=lf"]);
});

for (const place of ["part", "tasks.toml"]) test(`a drop waits on the milestone's branch while another repository lies at ${place} in its worktree, which no stash takes`, async (t) => {
  const s = stand(t);
  const at = s.milestone(1, all, UP);
  const part = join(s.root, place);
  s.loops["e2e-write-1"] = () => {
    rmSync(part, { force: true }); // Git deletes a repository in the place of a file
    s.git("init", "-q", place);
    git(part, "commit", "--allow-empty", "-qm", "feat: nested");
    writeFileSync(join(part, "pending"), "work");
    return false;
  };
  const drop = async () => (s.restart(), (await s.settle(at, await s.check(at), () => "drop")).choice);
  for (let i = 0; i < 2; i++) await assert.rejects(drop(), /No stash can keep (?:part|tasks\.toml) in \S+ and bring it back, since .*\. Move it away, then resume the run/);
  assert.equal(s.git("branch", "--show-current"), at.stored.branch);
  assert.equal(readFileSync(join(part, "pending"), "utf8"), "work");
  renameSync(part, join(s.dir, "moved"));
  assert.equal(await drop(), "drop");
  assert.equal(s.git("branch", "--show-current"), PROGRAM);
});
