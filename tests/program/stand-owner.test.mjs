// What of a milestone's stand goes to the owner, and what is merged or dropped without a question.
import assert from "node:assert/strict";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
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
    const at = s.milestone(1, all, { ...UP, "stack-up": failed === "stand-fix-1-1" ? "false" : "true", "stack-e2e": "false" });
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
  const at = s.milestone(1, all, { ...UP, "stack-e2e": "false" });
  const end = await s.check(at);
  assert.deepEqual([end.stored.disposition, end.stored.repos[0].head], ["stopped", s.git("rev-parse", "HEAD")]);
  assert.equal((await s.settle(at, end, (spec) => (assert.ok(choices(spec).includes("drop")), "drop"))).choice, "drop");
  assert.deepEqual([s.git("branch", "--show-current"), s.git("log", "-1", "--format=%s", at.stored.branch)], [PROGRAM, "test: another one"]);
});

// A milestone whose `script` ends with 75 until the file `ready` is there. `ask` settles it, and checks what the owner
// is asked meanwhile. `retry` goes on after their answer.
const lacking = (t, script, plan = all) => {
  const s = stand(t);
  const ready = join(s.dir, "ready");
  const needs = "Grant test access at https://example.org/settings";
  s.loops = { "e2e-write-1": () => true };
  const at = s.milestone(1, plan, { ...UP, "stack-build": "exit 1", "stack-up": "echo private-login", "stack-e2e": "true",
    [script]: `test -e '${ready}' || { echo '${needs}' >&2; exit 75; }` });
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
    const at = s.milestone(1, { qa: scenarios }, { "stack-up": `echo up >> '${calls}'`, "stack-down": `echo down >> '${calls}'; exit 3` });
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
  const at = s.milestone(n, plan, { ...scripts, "stack-e2e": "true" });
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
    { scripts: { ...UP, "stack-down": `test -e '${once}' || { touch '${once}'; exit 3; }` } });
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

for (const place of ["part", "t3.json"]) test(`a drop waits on the milestone's branch while another repository lies at ${place} in its worktree, which no stash takes`, async (t) => {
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
  for (let i = 0; i < 2; i++) await assert.rejects(drop(), /No stash can keep (?:part|t3\.json) in \S+ and bring it back, since .*\. Move it away, then resume the run/);
  assert.equal(s.git("branch", "--show-current"), at.stored.branch);
  assert.equal(readFileSync(join(part, "pending"), "utf8"), "work");
  renameSync(part, join(s.dir, "moved"));
  assert.equal(await drop(), "drop");
  assert.equal(s.git("branch", "--show-current"), PROGRAM);
});
