// What the check of a milestone on its stand gives: its verdicts, and what the loops that write and repair its tests or
// its start do to it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { beforeStep, commands, git, records, validate } from "../support/runtime.mjs";
import { provenTo } from "../support/repos.mjs";
import { PROGRAM, scenarios, stand, states, UP } from "../support/stand.mjs";

const { beginExecution, endExecution, watch } = await import("../../src/engine/executions.mjs");
const { E2ERun } = await import("../../src/program/keys.mjs");
const { verdictOf } = await import("../../src/program/stand.mjs");
const { addresses, bare, stopStands } = await import("../../src/program/stack.mjs");

const named = { mode: "named", names: ["export"] };
const writing = { e2e: { write: "Check the CSV", run: { mode: "none" } } };

test("the verdict of QA is its worst check, and no check at all is a blocked one", () => {
  assert.equal(verdictOf(states("pass", "pass")), "pass");
  assert.equal(verdictOf(states("pass", "blocked", "fail")), "fail");
  assert.equal(verdictOf(states("pass", "blocked")), "blocked");
  assert.equal(verdictOf([]), "blocked");
});

test("a run of the tests names its tests in the mode `named` and in no other", () => {
  for (const names of [undefined, [], ["export", " "]])
    assert.match(validate(E2ERun, { mode: "named", names }), /at least one test name/);
  for (const mode of ["none", "all"]) {
    assert.match(validate(E2ERun, { mode, names: ["export"] }), /Omit names/);
    assert.equal(validate(E2ERun, { mode }), true);
  }
  assert.equal(validate(E2ERun, named), true);
});

test("a stand needs both stand:up and stand:down, and starts neither without the other", async (t) => {
  const s = stand(t);
  for (const [n, name] of [[1, "stand:up"], [2, "stand:down"]]) {
    const { blocked } = await s.check(s.milestone(n, { qa: scenarios }, { [name]: "touch unexpected" }));
    assert.equal(blocked, "its commits can't go into the program");
    assert.match(s.hub.written.at(-1).body, /it could not start/);
    assert.ok(!existsSync(join(s.root, "unexpected")));
  }
});

test("a check of the stand begins no other part of it once somebody has closed the program's issue", async (t) => {
  for (const [when, scripts, plan] of [["written", { "stand:up": "touch unexpected", "stand:down": "true" }, { e2e: { write: "Check the CSV", run: { mode: "all" } } }],
    ["seen", { "stand:up": "true", "stand:down": "true" }, { qa: scenarios }]]) {
    const s = stand(t);
    let closed = false;
    const at = s.milestone(1, plan, scripts);
    at.c.endIfClosed = () => Effect.gen(function* () { if (closed) return yield* Effect.fail(new Error("the program ended")); });
    s.loops = { "e2e-write-1": () => { closed = true; s.commit("tests.js", "one"); return true; } };
    s.qa = () => { closed = true; return states("fail"); };
    await assert.rejects(s.check(at, () => assert.fail("built again")), /the program ended/, when);
    assert.ok(!existsSync(join(s.root, "unexpected")));
  }
});

test("a stand that waited for a person starts nothing once somebody has closed the program's issue", async (t) => {
  for (const name of ["stand-build-1-1", "stand-up-1-1", "e2e-1-1"]) {
    const s = stand(t);
    const at = s.milestone(1, { e2e: { write: "", run: { mode: "all" } } }, { ...UP, ...Object.fromEntries(["stand:build", "stand:up", "stand:e2e"].map((script) => [script, `echo ${script} >>'${join(s.dir, "ran")}'`])) });
    let closed = false;
    beginExecution("run1");
    t.after(() => endExecution("run1"));
    watch("run1", "issue", Effect.sync(() => closed), () => new Error("closed"));
    beforeStep(name, () => { closed = true; });
    await assert.rejects(s.check(at), /closed/, name);
    const ran = existsSync(join(s.dir, "ran")) ? readFileSync(join(s.dir, "ran"), "utf8").trim().split("\n") : [];
    assert.deepEqual(ran, { "stand-build-1-1": [], "stand-up-1-1": ["stand:build"], "e2e-1-1": ["stand:build", "stand:up"] }[name]);
  }
});

test("without stand:up the tests to write are written, and only QA that was asked for leaves the milestone unchecked", async (t) => {
  const s = stand(t);
  s.loops = { "e2e-write-1": () => true, "e2e-write-2": () => true };
  const asked = await s.check(s.milestone(1, { qa: scenarios, ...writing }));
  assert.ok("e2e-write-1" in s.started);
  assert.match(asked.blocked, /stand:up/);
  assert.deepEqual(asked.deferred, { qa: scenarios });
  const { failed, blocked, deferred } = await s.check(s.milestone(2, writing));
  assert.deepEqual([failed, blocked, deferred], [false, null, null]);
});

test("a repair of the start that leaves the checkout on another branch stops the check", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, { qa: scenarios }, { ...UP, "stand:up": "false" });
  s.loops = { "stand-fix-1-1": () => (s.git("switch", "-qc", "personal-work"), s.commit("private", "personal"), { branch: at.stored.branch }) };
  await assert.rejects(s.check(at), /personal-work/);
  assert.equal(s.started["stand-fix-1-1"].parent.branch, at.stored.branch);
  assert.equal(s.git("branch", "--show-current"), "personal-work");
});

test("a run of all tests finds the suite on the built branch, with what its writer added", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, { e2e: { write: "add import", run: { mode: "all" } } },
    { ...UP, "stand:e2e": `sh -c 'if test "$#" = 0; then cat suite; else echo "$@"; fi' sh` });
  at.stored.repos[0].head = s.commit("suite", "export");
  s.loops = { "e2e-write-1": () => (s.commit("suite", "export-csv import"), true) };
  const { failed, blocked } = await s.check(at);
  assert.deepEqual([failed, blocked], [false, null]);
  assert.match(at.c.shows.at(-1), /ran all tests and exited 0\.\n\nexport-csv import/);
});

test("mise passes selected test names literally without interpreting flags or starting another task", async (t) => {
  const s = stand(t);
  const names = ["--help", "a b", ":::", "another", "--", "it's", "$(touch unexpected)"];
  const at = s.milestone(1, { e2e: { write: "", run: { mode: "named", names } } },
    { ...UP, "stand:e2e": "sh selected.sh", another: 'touch "$HOME/unexpected"' });
  at.stored.repos[0].head = s.commit("selected.sh", 'printf "%s\\n" "$@" > "$HOME/selected"');
  const { failed, blocked } = await s.check(at);
  assert.deepEqual([failed, blocked], [false, null]);
  assert.equal(readFileSync(join(s.dir, "selected"), "utf8"), names.join("\n") + "\n");
  for (const path of [s.dir, s.root]) assert.equal(existsSync(join(path, "unexpected")), false);
});

test("a repair that did not pass its review is neither run nor merged unasked", async (t) => {
  const s = stand(t);
  s.loops = { "e2e-write-1": () => true, "e2e-fix-1-1": () => (s.commit("green", "1"), false) };
  const at = s.milestone(1, { e2e: { write: "Check the CSV", run: named } }, { ...UP, "stand:e2e": "test -e green #" });
  Object.assign(at.c.input, { ciCycles: 6, reviews: 2 });
  const end = await s.check(at); // without a `build`: a milestone built again would fail here
  assert.ok(!s.journal.has("e2e-1-1-again"));
  for (const { ciCycles, reviews } of Object.values(s.started)) assert.deepEqual([ciCycles, reviews], [6, 2]);
  assert.equal(end.stored.disposition, "stopped");
  assert.equal(end.stored.repos[0].head, s.git("rev-parse", "HEAD"));
  assert.deepEqual([end.failed, end.blocked], [false, null]);
  assert.deepEqual(end.deferred, { e2e: { write: "", run: named } });
});

test("a writer can add the stand, and a repair can replace both its start and its stop", async (t) => {
  const s = stand(t);
  const [oldDown, newUp] = ["old-down", "new-up"].map((name) => join(s.dir, name));
  s.loops = {
    "e2e-write-1": () => (s.scripts({ "stand:up": "exit 1", "stand:down": `touch '${oldDown}'` }), true),
    "stand-fix-1-1": () => (assert.ok(existsSync(oldDown)), s.scripts({ ...UP, "stand:up": `touch '${newUp}'` }), true),
  };
  const { failed, blocked } = await s.check(s.milestone(1, { qa: scenarios, ...writing }));
  assert.deepEqual([failed, blocked], [false, null]);
  assert.ok(existsSync(newUp));
  assert.match(s.started["stand-fix-1-1"].task, /`[^`]*stand:up` exited 1\.[^]*First write a test that fails as the start did[^]*starts the stand again from your commit/);
  assert.ok(!s.journal.has("e2e-1-1"));
});

for (const [what, left, said] of [
  ["a commit that is not the reviewed one", () => ({ head: "other" }), /reviewed head other differs/],
  ["uncommitted work", (s) => (writeFileSync(join(s.root, "pending"), "work"), true), /1 uncommitted paths/],
]) {
  test(`a loop that passed its review and leaves ${what} in its checkout does not pass`, async (t) => {
    const s = stand(t);
    s.loops = { "e2e-write-1": () => left(s) };
    const at = s.milestone(1, writing);
    assert.equal((await s.check(at)).stored.disposition, "stopped");
    assert.match(at.c.shows[0], said);
  });
}

test("a loop that changes the laws the members were built under does not pass, and its work reaches no stand", async (t) => {
  const s = stand(t, { members: ["api"] });
  const laws = "engineering/laws/api.md";
  s.commit(laws, "Name each error.");
  const at = s.milestone(1, { ...writing, qa: scenarios }, UP);
  s.loops = { "e2e-write-1": () => (s.commit(laws, "Number each error."), true) };
  const end = await s.check(at);
  assert.equal(end.stored.disposition, "stopped");
  assert.match(end.stored.outcome, /changed the shared laws, which only the plan of a milestone may change/);
  assert.equal(end.stored.repos[0].head, s.git("rev-parse", "HEAD"));
  assert.ok(!s.journal.has("stand-up-1-1"));
  assert.deepEqual(end.deferred, { qa: scenarios, ...writing });
});

test("the laws of a single repository are its own: a loop there may change them", async (t) => {
  const s = stand(t);
  s.loops = { "e2e-write-1": () => (s.commit("engineering/laws/tests.md", "Name each scenario."), true) };
  assert.equal((await s.check(s.milestone(1, writing))).stored.disposition, "passed");
});

test("a loop on the stand of several repositories is given each at the milestone's branch, or at the program's if the build left it out", async (t) => {
  const s = stand(t, { members: ["api", "web"] });
  s.loops = { "e2e-write-1": () => true };
  const at = s.milestone(1, writing);
  at.stored.repos = at.stored.repos.filter(({ repo }) => repo !== "web");
  await s.check(at);
  const { refs } = s.started["e2e-write-1"].parent;
  assert.equal(readFileSync(refs, "utf8"), `[refs]\napi = "${at.stored.branch}"\nweb = "${PROGRAM}"\n`);
  assert.match(s.started["e2e-write-1"].task, new RegExp(`\`web\`: \`${s.repos.web}\``));
});

test("a stand that did not stop keeps its first stop command, and its repair never starts", async (t) => {
  const s = stand(t);
  const calls = join(s.dir, "calls");
  await assert.rejects(s.check(s.milestone(1, { qa: scenarios }, { "stand:up": "exit 1", "stand:down": `echo down >> '${calls}'; exit 3` })),
    /did not stop: .* exited 3/);
  assert.equal(readFileSync(calls, "utf8"), "down\ndown\n");
  assert.deepEqual(s.started, {});
  const saved = records.get("stands/run1/p-m1");
  assert.match(saved.down, /stand:down$/);
  assert.match(s.git("show", `${saved.head}:tasks.toml`), /exit 3/);
});

test("a repair that removes the runner of the tests leaves the milestone unchecked", async (t) => {
  const s = stand(t);
  s.loops = { "e2e-write-1": () => true, "e2e-fix-1-1": () => (s.scripts(UP), true) };
  const end = await s.check(s.milestone(1, { e2e: { write: "Check the CSV", run: named } }, { ...UP, "stand:e2e": "false" }));
  assert.match(end.blocked, /no stand:e2e task/);
  assert.equal(end.failed, false);
});

// The step that configures the stand is in the journal of a run that goes on after a pause.
for (const stage of ["stand-build", "stand-up", "e2e", "qa-end"]) {
  test(`a commit made while the run was paused before ${stage} stops the check there`, async (t) => {
    const s = stand(t);
    const at = s.milestone(1, { qa: scenarios, e2e: { write: "", run: { mode: "all" } } }, { ...UP, "stand:build": "true", "stand:e2e": "true" });
    const next = `${stage}-1-1`;
    s.before[next] = () => { throw new Error("paused"); };
    await assert.rejects(s.check(at), /paused/);
    assert.ok(s.journal.has("stack-1-1"));
    s.commit("moved", "unreviewed");
    s.before = {};
    s.restart();
    await assert.rejects(s.check(at), /Expected a clean milestone/);
    assert.ok(!s.journal.has(next));
  });
}

test("a checkout that moved cannot stand in for the reviewed build", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, { qa: scenarios }, UP);
  s.commit("after", "unreviewed");
  await assert.rejects(s.check(at), /Expected a clean milestone/);
  assert.ok(!s.journal.has("stand-up-1-1"));
});

test("no script of a stand runs in another worktree at the place of the program's, though it stands at the same commit", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, { qa: scenarios }, UP);
  provenTo(s.root, "somebody");
  await assert.rejects(s.check(at), /was not created by program\/p, so nothing in it changes/);
  assert.ok(!s.journal.has("stand-up-1-1"));
});

test("a script of a stand that has to wait for its turn begins only where each repository is still clean at the commit of its build", async (t) => {
  const s = stand(t, { members: ["api"] });
  const scripts = Object.fromEntries(["stand:build", "stand:up", "stand:e2e"].map((name) => [name, `echo ${name} >> ../ran`]));
  const write = (path) => ({ change: () => writeFileSync(join(path, "personal"), "mine"), back: () => rmSync(join(path, "personal")) });
  const move = (path) => ({ change: () => git(path, "switch", "-qc", "mine"), back: () => { git(path, "switch", "-q", "-"); git(path, "branch", "-qD", "mine"); } });
  for (const [n, [task, changed, { change, back }]] of [
    ["stand:build", s.root, write(s.root)], ["stand:up", s.root, write(s.root)], ["stand:up", s.repos.api, write(s.repos.api)],
    ["stand:e2e", s.root, write(s.root)], ["stand:e2e", s.repos.api, move(s.repos.api)],
  ].entries()) {
    const at = s.milestone(n + 1, { qa: scenarios, e2e: { write: "", run: { mode: "all" } } }, { ...UP, ...scripts });
    writeFileSync(join(s.root, "../ran"), "");
    // The run has seen the repositories by then, and the shell of the script waits for the lock.
    commands.on = (file, args) => { if (file === "sh" && args.some((arg) => arg.includes(` ${task}`))) change(); };
    await assert.rejects(s.check(at), new RegExp(`${changed} changed while a command waited for its turn\\. Move your work away`), task);
    commands.on = null;
    assert.ok(!readFileSync(join(s.root, "../ran"), "utf8").includes(task), task);
    back();
    // Once the work has gone, the step runs again and the script begins.
    s.restart();
    s.qa = states("pass");
    await s.check(at);
    assert.ok(readFileSync(join(s.root, "../ran"), "utf8").includes(task), task);
  }
});

test("tests that a change right after their claim kept from starting run once somebody has taken it back, on the same stand", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, { e2e: { write: "", run: { mode: "all" } } }, { ...UP, "stand:e2e": "echo ran >> ../ran" });
  const file = join(s.root, "tasks.toml"), text = readFileSync(file, "utf8");
  // The run has looked at the repository and claimed the attempt by then.
  records.set = (key, value) => {
    Map.prototype.set.call(records, key, value);
    if (Object.values(value?.checks ?? {}).some((check) => !check.result)) writeFileSync(file, "{");
  };
  await assert.rejects(s.check(at).finally(() => { delete records.set; }), /shop changed while a command waited for its turn\. Move your work away, then run t3 workflow resume run1/);
  writeFileSync(file, text);
  s.restart();
  assert.equal((await s.check(at)).failed, false);
  assert.equal(readFileSync(join(s.root, "../ran"), "utf8"), "ran\n");
});

test("every script of a stand is that of the milestone's commit, also after somebody edited the file as the run read it and took that back", async (t) => {
  const s = stand(t, { members: ["api"] });
  const ran = join(s.dir, "ran"), file = join(s.root, "tasks.toml");
  const say = (who) => Object.fromEntries(["build", "up", "e2e", "down"].map((name) => [`stand:${name}`, `echo ${who}-${name} >> '${ran}'`]));
  // Somebody edits it right before the step reads it, or right after that. They can take it back at the next look of the run, which then sees nothing.
  for (const [i, [moment, kind, back]] of [["before", "stack"], ["after", "stack"], ["before", "e2e"], ["before", "stack", true], ["before", "e2e", true]].entries()) {
    const n = i + 1, step = `${kind}-${n}-1`;
    const at = s.milestone(n, { e2e: { write: "", run: { mode: "all" } } }, say(`committed-${n}`));
    const committed = readFileSync(file, "utf8");
    writeFileSync(ran, "");
    let looks = 0;
    s.before = { [step]: () => { looks = 1; } };
    // The member comes last in a look, and then the run reads the scripts. The next look at the platform follows that.
    const [path, look] = moment === "before" ? [s.repos.api, 1] : [s.root, 2];
    let edited = false;
    commands.on = (command, args, { cwd } = {}) => {
      if (!looks || command !== "git" || !args.includes("--porcelain=v2")) return;
      if (edited && back) {
        looks = 0;
        writeFileSync(file, committed);
      } else if (cwd === path && looks++ === look) {
        edited = true;
        writeFileSync(file, committed.replaceAll("committed-", "personal-"));
      }
    };
    // T3 makes a second attempt of a read by itself.
    if (back) await s.check(at).then(() => {}, ({ message }) => assert.match(message, /Working files differ/));
    else await assert.rejects(s.check(at), /Expected a clean milestone\/p-m\d in \S+shop at \w+, found .* with 1 uncommitted paths\. Move your work away, then run t3 workflow resume run\d/, `${moment} ${step}`);
    commands.on = null;
    s.before = {};
    assert.ok(back || !s.journal.has(step), `${moment} ${step}`);
    assert.doesNotMatch(readFileSync(ran, "utf8"), /personal/);
    s.git("restore", "tasks.toml");
    s.restart();
    assert.equal((await s.check(at)).failed, false);
    assert.ok(edited);
    await stopStands(`run${n}`).run();
    assert.equal(readFileSync(ran, "utf8"), ["build", "up", "e2e", "down"].map((name) => `committed-${n}-${name}\n`).join(""));
  }
});

test("the tests on a stand run by the script of the commit that repaired them", async (t) => {
  const s = stand(t);
  const ran = join(s.dir, "ran");
  s.loops = { "e2e-fix-1-1": () => (s.scripts({ ...UP, "stand:e2e": `echo repaired >> '${ran}'` }), true) };
  const end = await s.check(s.milestone(1, { e2e: { write: "", run: { mode: "all" } } }, { ...UP, "stand:e2e": `echo first >> '${ran}'; exit 1` }));
  assert.equal(end.failed, false);
  assert.equal(readFileSync(ran, "utf8"), "first\nrepaired\n");
});

test("the line a loop is given runs a command as the stand does, without the variables of its own shell", () => {
  const line = `${bare({ env: { PATH: process.env.PATH, STAND_ID: "it's" } })} 'echo "$STAND_ID" "\${ONLY_HERE-none}" "$@"' sh 'a b'`;
  assert.equal(execFileSync("sh", ["-c", line], { encoding: "utf8", env: { ...process.env, ONLY_HERE: "1" } }), "it's none a b\n");
});

// Only an epic changes branches under the writer of the tests.
for (const epic of [true, false]) {
  test(`QA sends a build back, ${epic ? "to a new epic" : "on its own branch"}, and the repair of the tests starts from what was built again`, async (t) => {
    const s = stand(t);
    const at = s.milestone(1, { qa: scenarios, e2e: { write: "Check the CSV", run: named } },
      { ...UP, "stand:e2e": "test ! -e rebuilt || test -e repaired || { echo 'columns differ'; exit 1; } #" });
    if (epic) s.git("switch", "-qc", at.stored.branch = "epic/a");
    const branch = epic ? "epic/b" : at.stored.branch;
    let base;
    s.qa = states("fail");
    s.loops = {
      "e2e-write-1": () => (s.commit("scenario", "CSV"), true),
      "e2e-fix-1-2": () => {
        assert.equal(s.git("branch", "--show-current"), branch);
        assert.equal(s.git("show", "HEAD:scenario"), "CSV");
        s.commit("repaired", "test repair");
        return true;
      },
    };
    const end = await s.check(at, (suffix, report, { stored }) => Effect.sync(() => {
      assert.equal(suffix, "/qa1");
      assert.match(report, /QA 1: ❌/);
      if (epic) s.git("switch", "-qc", branch);
      base = s.commit("rebuilt", "QA repair");
      s.qa = states("pass");
      return { built: { runId: "rebuilt" }, stored: { ...stored, branch, summary: "CSV updated", repos: [{ ...stored.repos[0], head: base }] } };
    }));
    assert.deepEqual(Object.keys(s.started), ["e2e-write-1", "e2e-fix-1-2"]);
    const fix = s.started["e2e-fix-1-2"];
    const doors = addresses(end.shown.stand);
    assert.equal(fix.base, base);
    assert.ok(s.briefs["qa-1-2"].includes(doors));
    assert.doesNotMatch(s.briefs["qa-1-2"], /stack-up\.log/);
    assert.match(fix.task, /stack-e2e exited 1\.[^]*columns differ/);
    assert.ok(!fix.task.includes(doors));
    assert.ok(fix.task.includes("'export'"));
    if (epic) {
      assert.ok(!("continue" in fix));
      for (const detail of ["Export the orders", "Check the CSV", "Report of e2e-write-1", "CSV updated", "stand-b/1-2/stack-e2e.log"])
        assert.ok(fix.task.includes(detail), detail);
    } else assert.equal(fix.continue, "e2e-write-1");
    assert.ok(s.journal.has("e2e-1-2-again"));
    assert.deepEqual([end.stored.branch, end.stored.disposition, end.failed, end.blocked], [branch, "passed", false, null]);
  });
}

test("a milestone its stand refuses is built again at most twice, also when the owner has it checked once more", async (t) => {
  const s = stand(t);
  s.qa = states("fail");
  let builds = 0;
  const build = (suffix, _, { built, stored }) => Effect.sync(() => (assert.equal(suffix, `/qa${++builds}`), { built, stored }));
  const at = s.milestone(1, { qa: scenarios }, UP);
  const first = await s.check(at, build);
  assert.deepEqual([first.failed, builds], [true, 2]);
  const second = await s.check({ ...at, stored: first.stored }, build, first.next);
  assert.deepEqual([second.failed, builds], [true, 2]);
});

for (const cut of ["stand-up-1-1", "e2e-1-1"]) {
  test(`a check that ran out of time at ${cut} gives no verdict on the work and starts no repair`, async (t) => {
    const s = stand(t);
    s.loops = { "e2e-write-1": () => true };
    const at = s.milestone(1, { e2e: { write: "Check the CSV", run: named } }, { ...UP, "stand:e2e": "true" });
    s.journal.set(cut, { said: "timeout", code: 124, timedOut: true, tail: "time limit" });
    const { failed, blocked } = await s.check(at);
    assert.equal(failed, false);
    assert.ok(blocked);
    assert.match(at.c.shows.at(-1), /time limit/);
    assert.deepEqual(Object.keys(s.started), ["e2e-write-1"]);
  });
}
