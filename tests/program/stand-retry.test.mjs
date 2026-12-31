// What a check of a stand does once and what it repeats: builds asked for by commit, tests run again after a repair, and
// a run that goes on after a reply was lost.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { wordKey } from "../support/records.mjs";
import { commands, git, records } from "../support/runtime.mjs";
import { scenarios, stand, states, UP } from "../support/stand.mjs";

const { standUp, stopStands } = await import("../../src/program/stack.mjs");

const all = { mode: "all" };
// A stand scenario with a file that gets a line for each commit its builds were asked for, once each.
const ordering = (t) => {
  const s = stand(t);
  const orders = join(s.dir, "orders");
  const build = `head=$(git rev-parse HEAD); grep -qsx "$head" '${orders}' || echo "$head" >> '${orders}'`;
  const ordered = `grep -qx "$(git rev-parse HEAD)" '${orders}'`;
  return { s, build, ordered, orders: () => readFileSync(orders, "utf8").trim().split("\n") };
};

test("the writer of the tests and the repair of the start move the platform before its stand is up, and the repair of a test runs the tests again on the stand as it is", async (t) => {
  const { s, build, ordered, orders } = ordering(t);
  const at = s.milestone(1, { e2e: { write: "Check the CSV", run: all } }, {
    "stand:build": build, "stand:up": `${ordered} && test -f stand-fix-1-1`, "stand:down": "true",
    "stand:e2e": `if test -f e2e-fix-1-1; then echo success; exit 0; fi
      echo 'first line'
      echo 'first diagnostic' >&2
      printf '%10000s' 'end of failure'
      exit 1`,
  });
  at.c.setup.left = { common: "private decision", repos: { platform: "the platform's report", api: "another repository's report" } };
  const commits = [at.stored.repos[0].head];
  for (const id of ["e2e-write-1", "stand-fix-1-1", "e2e-fix-1-1"]) s.loops[id] = () => {
    const { base, task, parent } = s.started[id];
    assert.equal(base, commits.at(-1));
    assert.match(parent.begun, /private decision[^]*the platform's report/);
    assert.doesNotMatch(parent.begun, /another repository/);
    assert.doesNotMatch(task, /private decision/);
    return commits.push(s.commit(id, id)) > 0;
  };
  const end = await s.check(at);
  assert.deepEqual([end.failed, end.blocked], [false, null]);
  assert.deepEqual(Object.keys(s.started), ["e2e-write-1", "stand-fix-1-1", "e2e-fix-1-1"]);
  assert.equal(s.started["e2e-fix-1-1"].continue, "e2e-write-1");
  assert.deepEqual(orders(), commits.slice(0, 3));
  const logs = [...at.c.shows.at(-1).matchAll(/`([^`]+stack-e2e[^`]+)`/g)].map((m) => m[1]);
  assert.equal(new Set(logs).size, 4);
  const read = (suffix) => readFileSync(logs.find((file) => file.endsWith(suffix)), "utf8");
  assert.match(read("stack-e2e.out"), /^first line[^]*end of failure$/);
  assert.match(read("stack-e2e.log"), /^first diagnostic/);
  assert.equal(read("again.out"), "success\n");
  // Nothing of it runs again in a new pass.
  s.loops = {};
  s.restart();
  assert.deepEqual((await s.check(at)).stored, end.stored);
  assert.deepEqual(orders(), commits.slice(0, 3));
  // The owner's preview is of the last commit.
  await stopStands("run1").run();
  assert.equal((await standUp(at.c, end.stored, "1").run()).up.code, 0);
  assert.deepEqual(orders(), commits);
});

test("work begun before is withheld from the loops of a milestone the owner wants built anew", async (t) => {
  const s = stand(t);
  s.loops = { "e2e-write-1": () => true };
  const at = s.milestone(1, { fresh: true, e2e: { write: "Check the CSV", run: { mode: "none" } } });
  at.c.setup.left = { common: "private decision", repos: {} };
  await s.check(at);
  assert.ok(!("begun" in s.started["e2e-write-1"].parent));
});

test("tests whose reply was lost keep their outcome, are not run again, and answer for no other selection", async (t) => {
  const s = stand(t);
  const calls = join(s.dir, "calls");
  const at = s.milestone(1, { e2e: { write: "", run: all } }, { ...UP, "stand:e2e": `echo run >> '${calls}'
    if test -e "$STAND_STATE/order"; then echo OK; exit 0; fi
    touch "$STAND_STATE/order"
    echo 'fail: missing order'
    exit 1` });
  s.after["e2e-1-1"] = () => { throw new Error("lost reply"); };
  await assert.rejects(s.check(at), /lost reply/);
  s.after = {};
  assert.ok(!s.journal.has("e2e-1-1"));
  s.restart();
  const named = { ...at.c, milestone: { ...at.c.milestone, e2e: { write: "", run: { mode: "named", names: ["export"] } } } };
  await assert.rejects(s.check({ ...at, c: named }), /selection for e2e-1-1/);
  // The loop finds the fault in the product and changes nothing: the milestone is built again.
  s.restart();
  s.loops = { "e2e-fix-1-1": () => true };
  let builds = 0;
  await s.check(at, () => Effect.sync(() => (builds++, { built: { runId: "again" }, stored: null })));
  assert.equal(builds, 1);
  assert.equal(readFileSync(calls, "utf8"), "run\n");
  assert.match(s.started["e2e-fix-1-1"].task, /mise run --quiet stand:e2e -- "\$@"' sh/);
  assert.match(s.started["e2e-fix-1-1"].task, /stack-e2e exited 1\.\n\nfail: missing order/);
});

test("an epic that builds a milestone again keeps the comparison of a repository it left alone", async (t) => {
  const s = stand(t, { members: ["api"] });
  s.qa = states("fail");
  const at = s.milestone(1, { qa: scenarios }, UP);
  const comparison = { description: "Export adds headers", head: at.stored.repos[1].head, base: "a".repeat(40), format: "txt", folder: s.dir,
    before: "b".repeat(64), after: "c".repeat(64) };
  const repos = at.stored.repos.map((r) => ({ ...r, comparison }));
  const end = await s.check({ ...at, stored: { ...at.stored, repos } }, (_, __, { stored }) => Effect.sync(() => {
    for (const path of [s.root, s.repos.api]) git(path, "switch", "-qc", "epic/again");
    s.qa = states("pass");
    const [platform, api] = stored.repos.map(({ comparison: _, ...r }) => r);
    return { built: {}, stored: { ...stored, branch: "epic/again", repos: [{ ...platform, head: s.commit("export", "headers") }, api] } };
  }));
  assert.equal(end.stored.branch, "epic/again");
  assert.deepEqual(end.stored.repos.map((r) => r.comparison), [undefined, comparison]);
});

test("tests that exist need no writer, and the repair of their runner uses the same stand and no new build", async (t) => {
  const { s, build, ordered, orders } = ordering(t);
  const ups = join(s.dir, "ups");
  s.loops = { "e2e-fix-1-1": () => (s.commit("repaired", "runner"), true) };
  const at = s.milestone(1, { e2e: { write: "", run: all } }, { "stand:build": build, "stand:up": `${ordered} && echo up >> '${ups}'`, "stand:down": "true",
    "stand:e2e": "test -f repaired || { echo 'runner broken'; exit 1; }" });
  const end = await s.check(at);
  assert.deepEqual([end.failed, end.blocked, end.next.reworks], [false, null, 0]);
  const { task, ...fix } = s.started["e2e-fix-1-1"];
  assert.ok(!("continue" in fix));
  assert.match(task, /stack-e2e exited 1.*runner broken.*Export the orders.*all tests/s);
  assert.ok(s.journal.has("e2e-1-1-again"));
  assert.deepEqual(orders(), [at.stored.repos[0].head]);
  assert.equal(readFileSync(ups, "utf8"), "up\n");
});

for (const code of [0, 9, 75]) {
  const result = { 0: "starts the stand", 9: "is told and starts the stand all the same", 75: "keeps the stand down" }[code];
  test(`a build request that exits ${code} ${result}, for QA and for the owner's preview alike`, async (t) => {
    const s = stand(t);
    s.qa = states("blocked");
    for (const [n, preview] of [[1, false], [2, true]]) {
      const at = s.milestone(n, { qa: scenarios }, { ...UP, "stand:build": `exit ${code}` });
      const shown = preview ? await standUp(at.c, at.stored, "1").run() : (await s.check(at)).shown;
      assert.equal(shown.blocker?.script, code === 75 ? "stack-build" : undefined);
      assert.equal(shown.up?.code, code === 75 ? undefined : 0);
      assert.equal(s.journal.has(`qa-${n}-1`), !preview && code !== 75);
      assert.equal(records.has(`stands/run${n}/p-m${n}`), code !== 75);
      if (code === 9) assert.match(at.c.heads[0], preview ? /Preview build exited 9/ : /build request failed/);
    }
  });
}

test("a dirty checkout leaves the outcome of the tests unknown, and neither cleaning it nor a new commit runs them again", async (t) => {
  const s = stand(t);
  const calls = join(s.dir, "calls");
  const at = s.milestone(1, { e2e: { write: "", run: all } }, { ...UP, "stand:e2e": `echo run >> '${calls}'; touch pending` });
  const check = (head) => {
    s.restart();
    return s.check({ ...at, stored: { ...at.stored, repos: [{ ...at.stored.repos[0], head }] } });
  };
  const { head } = at.stored.repos[0];
  await assert.rejects(check(head), /Expected a clean milestone\S* in .* with 1 uncommitted paths\. Unknown outcome of e2e-1-1\. Cancel run1 and replan/);
  rmSync(join(s.root, "pending"));
  await assert.rejects(check(head), /Unknown outcome of e2e-1-1.*fresh stand/);
  await assert.rejects(check(s.commit("later", "updated")), /revisions or selection for e2e-1-1/);
  assert.equal(readFileSync(calls, "utf8"), "run\n");
  await stopStands("run1").run();
  assert.ok(!records.has("stands/run1/p-m1"));
});

for (const status of ["completed", "cancelled"]) test(`a commit that a person makes after the writer of the tests, which ${status === "completed" ? "passed" : "somebody cancelled"}, waits for them, and goes to no remote`, async (t) => {
  const s = stand(t);
  const at = s.milestone(1, { e2e: { write: "Check CSV", run: { mode: "none" } } });
  s.loops["e2e-write-1"] = () => (s.commit("check", "test"), { status });
  s.before["e2e-write-1/head"] = () => s.commit("private", "mine");
  await assert.rejects(s.check(at), /Move your work away, then (?:run t3 workflow resume|resume the run)/);
  assert.doesNotMatch(git(`${s.root}.git`, "log", "--all", "--format=%s"), /private/);
});

test("a repair that somebody cancels before it begins leaves the commit that the owner accepted before", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, { e2e: { write: "Check CSV", run: { mode: "none" } } });
  // The last session of the program there ended before a commit of the owner.
  const earlier = s.git("rev-parse", "HEAD~");
  records.set(wordKey(s.root, at.stored.branch), { run: "run1", at: { branch: at.stored.branch, head: earlier, dirty: 0 } });
  s.loops["e2e-write-1"] = () => ({ status: "cancelled" });
  assert.match((await s.check(at)).stored.outcome, /cancelled without an accepted result/);
  assert.equal(records.get(wordKey(s.root, at.stored.branch)).at.head, s.git("rev-parse", "HEAD"));
});

test("a commit that a person makes between two looks at the writer's checkout goes to no remote", async (t) => {
  const s = stand(t);
  t.after(() => { commands.on = null; });
  const at = s.milestone(1, { e2e: { write: "Check CSV", run: { mode: "none" } } });
  s.loops["e2e-write-1"] = () => (s.commit("check", "test"), true);
  s.before["e2e-write-1/head"] = () => {
    let looks = 0;
    commands.on = (file, args) => { if (file === "git" && args.includes("--porcelain=v2") && ++looks === 2) s.commit("private", "mine"); };
  };
  await assert.rejects(s.check(at), /at \w+, found milestone/);
  assert.doesNotMatch(git(`${s.root}.git`, "log", "--all", "--format=%s"), /private/);
});

test("QA waits for a person who switches a member behind its last look", async (t) => {
  const s = stand(t, { members: ["api"] });
  const at = s.milestone(1, { qa: scenarios }, UP);
  s.before["qa-1-1/laws"] = () => git(s.repos.api, "switch", "-qc", "personal");
  await assert.rejects(s.check(at), /Move your work away and switch back to milestone\/p-m1, then run t3 workflow resume/);
  assert.deepEqual(Object.keys(s.briefs), []);
  git(s.repos.api, "switch", "-q", at.stored.branch);
  s.before = {};
  s.restart();
  assert.equal((await s.check(at)).failed, false);
});

test("a change of a person during a run without a script of the tests waits for them, and the check goes on once they take it back", async (t) => {
  const s = stand(t, { members: ["api"] });
  const at = s.milestone(1, { e2e: { write: "", run: all } }, UP);
  const file = join(s.root, "personal");
  let looks = 0;
  s.before["e2e-1-1"] = () => { looks = 1; };
  commands.on = (command, args, { cwd }) => {
    if (looks && command === "git" && cwd === s.root && args.includes("--porcelain=v2") && looks++ === 2) writeFileSync(file, "mine");
  };
  await assert.rejects(s.check(at), /1 uncommitted paths\. Move your work away, then run t3 workflow resume run1/);
  commands.on = null;
  rmSync(file);
  s.restart();
  // The run claims no attempt, which a stop of the server right after that would leave with an unknown outcome.
  const claims = [];
  records.set = (key, value) => {
    if (value?.checks) claims.push(Object.keys(value.checks));
    Map.prototype.set.call(records, key, value);
  };
  t.after(() => { delete records.set; });
  assert.match((await s.check(at)).blocked, /no task `stand:e2e`/);
  assert.deepEqual(claims, []);
});
