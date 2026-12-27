// A loop on a real project: the gate it reads from the commit, the branch and the base it holds its coder to, and when
// repeated work counts as no progress.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { GATE, sandbox } from "../support/repos.mjs";
import { commands, fakeAgent, git, records } from "../support/runtime.mjs";

const { dir: tmp, repo, cleanup } = sandbox("loop-project");
after(cleanup);
process.env.TMPDIR = join(tmp, "scratch");
mkdirSync(process.env.TMPDIR);
const write = (cwd, name, text) => writeFileSync(join(cwd, name), text);
const commit = (cwd) => {
  git(cwd, "add", ".");
  git(cwd, "commit", "--allow-empty", "-qm", "test: change the project");
  return git(cwd, "rev-parse", "HEAD");
};
const calls = [];
let project, code, review, made = 0;
beforeEach(() => {
  records.clear();
  project = repo(`worker-${++made}`, { files: { "t3.json": GATE } });
});
T3.agent = fakeAgent((name, { brief }) => {
  calls.push(name);
  if (name.startsWith("reviewer")) review = brief;
  const value = name.startsWith("coder") ? { status: "done", report: "ready", observations: [], ...code() }
    : name.startsWith("reviewer") ? { score: 9, findings: [], review: "done", observations: [] } : { summary: "summary" };
  return { outcome: "done", value };
});
T3.stop = (reason) => Effect.fail(new Error(reason));
const loop = (await import("../../workflows/review-loop.mjs")).default;
const run = async (id, options, coder = () => ({})) => {
  calls.length = 0;
  review = undefined;
  code = coder;
  const input = { project, task: "Do work", ciCycles: 1, ...options };
  try {
    return await loop.body(input, { id }).run();
  } finally {
    await loop.onEnd(input, { id, outcome: "completed" }).run();
  }
};

test("a gate that git ignores is no gate, and a command the input gives runs in its place", async () => {
  git(project, "rm", "-q", "--cached", "t3.json");
  write(project, ".gitignore", "t3.json\n");
  commit(project);
  await assert.rejects(run("ignored"), /No CI command.*t3.json.*pass "ci"/s);
  assert.deepEqual(calls, []);
  assert.equal((await run("override", { ci: 'echo once >> "$HOME/override"' })).disposition, "passed");
  assert.equal(readFileSync(join(tmp, "override"), "utf8"), "once\n");
});

test("a repeated failure costs one retry: changing times, log paths and prose do not grant more", async () => {
  const failing = 'echo attempt >> "$HOME/ci-history"; echo "error: no fonts after $$ms"; exit 8';
  await assert.rejects(run("red", { ci: failing, ciCycles: 15 }, () => ({ report: "attempt " + calls.length })),
    /no progress.*CI.*exit 8.*2\/15.*0\/3/);
  assert.deepEqual(calls, ["coder-1", "coder-2", "summary"]);
  assert.equal(readFileSync(join(tmp, "ci-history"), "utf8"), "attempt\nattempt\n");
  const evidence = records.get("review-loop/runs/red").evidence;
  assert.equal(evidence.length, 2);
  for (const record of evidence) assert.match(readFileSync(/Log in `([^`]+)`/.exec(record)[1], "utf8"), /no fonts/);
  const flaky = 'test -f "$HOME/recovered" || { touch "$HOME/recovered"; exit 8; }';
  assert.equal((await run("retry", { ci: flaky, ciCycles: 2 })).ciCycles, 2);
  assert.deepEqual(calls, ["coder-1", "coder-2", "reviewer-2", "summary"]);
  const changing = 'test -f "$HOME/new" && echo "error: brush" || echo "error: ink"; touch "$HOME/new"; exit 8';
  await assert.rejects(run("different", { ci: changing, ciCycles: 5 }), /no progress.*3\/5/);
  assert.deepEqual(calls, ["coder-1", "coder-2", "coder-3", "summary"]);
  // The shell names the log of each cycle, and a suite that passed before the fault counts no faults.
  await assert.rejects(run("missing", { ci: "shop-build --check", ciCycles: 5 }), /no progress.*2\/5/);
  const suites = 'echo "test result: ok. 23 passed; 0 failed; 0 ignored"; test -f "$HOME/second" && echo "error: image download" || echo "error: database refused"; touch "$HOME/second"; exit 1';
  await assert.rejects(run("suites", { ci: suites, ciCycles: 5 }), /no progress.*3\/5/);
  // The names of tests that passed say nothing of the failure.
  const named = 'for n in 400 401 403 404 410 429; do echo "ok $n - handles errors for HTTP"; echo "test handles::error_$n ... ok"; done; ';
  const store = 'test -f "$HOME/named" && echo "store: error with an image" || echo "store: error with a table"; touch "$HOME/named"; exit 1';
  await assert.rejects(run("named", { ci: named + store, ciCycles: 5 }), /no progress.*3\/5/);
  // Jest marks what a file printed, which is no failed test.
  await assert.rejects(run("printed", { ci: 'echo "  ● Console"; ' + store.replaceAll("named", "printed"), ciCycles: 5 }), /no progress.*3\/5/);
  // What pytest says after the name of a test changes, and a time in the name of a test is no time it took.
  await assert.rejects(run("detail", { ci: 'echo "FAILED test_jobs.py::test_job - AssertionError: assert $(date +%N)"; exit 1', ciCycles: 5 }), /no progress.*2\/5/);
  const times = 'test -f "$HOME/late" && echo "✖ expires after 2s (0.3ms)" || echo "✖ expires after 1s (0.2ms)"; touch "$HOME/late"; exit 1';
  await assert.rejects(run("times", { ci: times, ciCycles: 5 }), /no progress.*3\/5/);
  // Tests of two files can have the same name, and unittest of Python counts below the names.
  for (const name of ["csv", "xml"]) writeFileSync(join(tmp, `${name}.test.mjs`), `import { existsSync } from "node:fs"; import { test } from "node:test";
    test("rejects invalid input", () => { if (existsSync(new URL("other", import.meta.url)) === ${name === "xml"}) throw new Error("accepted"); });`);
  await assert.rejects(run("same", { ci: `status=0; env -u NODE_TEST_CONTEXT node --test --test-reporter=spec '${tmp}/csv.test.mjs' '${tmp}/xml.test.mjs' || status=1; touch '${tmp}/other'; exit $status`, ciCycles: 5 }), /no progress.*3\/5/);
  await assert.rejects(run("place", { ci: 'echo "✖ tax (0.4ms)"; echo "test at ../../scratch/$(mktemp -u tmp.XXXXXXXXXX)/same.test.mjs:1:32"; exit 1', ciCycles: 5 }), /no progress.*2\/5/);
  // The parameters of a test can have spaces, and tell one from another.
  const pytest = (name, word = "FAILED") => `echo "${word} a folder/test_jobs.py::Jobs::test_job[${name}] - AssertionError: assert $(date +%N) == a[0] - 1"; exit 1`;
  await assert.rejects(run("spaces", { ci: pytest("CSV file - new"), ciCycles: 5 }), /no progress.*2\/5/);
  await assert.rejects(run("errors", { ci: pytest("CSV", "ERROR"), ciCycles: 5 }), /no progress.*2\/5/);
  await assert.rejects(run("names", { ci: 'test -f "$HOME/first" && t=second || t=first; touch "$HOME/first"; ' + pytest("CSV - $t"), ciCycles: 5 }), /no progress.*3\/5/);
  // A log can name a program, and a folder can have a number, where one failure differs from another by that alone.
  for (const [id, line] of [["log", "ERROR checkout.py - No stock of $t"], ["folder", "✖ tax (1ms)\\ntest at billing-$t/tax.test.mjs:1:33"], ["task", "[test] ✖ tax of $t (1ms)\\n[test] Error: wrong"],
    ["tasks", "[api-$t] FAIL: test_health (test_health.Smoke.test_health)"]])
    await assert.rejects(run(id, { ci: `test -f "$HOME/${id}" && t=202502 || t=202501; touch "$HOME/${id}"; printf "${line}\\n"; exit 1`, ciCycles: 5 }), /no progress.*3\/5/, id);
  const python = 'test -f "$HOME/rate" && t=shipping || t=rate; touch "$HOME/rate"; echo "ERROR: test_$t (test_price.Price.test_$t)"; echo "FAILED (errors=1)"; exit 1';
  await assert.rejects(run("python", { ci: python, ciCycles: 5 }), /no progress.*3\/5/);
  // Two suites side by side fail in another order the second time.
  const beside = 'test -f "$HOME/turned" && echo "error: ink" || echo "error: brush"; test -f "$HOME/turned" && echo "error: brush" || echo "error: ink"; touch "$HOME/turned"; exit 8';
  await assert.rejects(run("beside", { ci: beside, ciCycles: 5 }), /no progress.*2\/5/);
  // The reporter of Node marks the test that failed, and counts at the end.
  const node = `env -u NODE_TEST_CONTEXT node --test --test-reporter=spec '${join(tmp, "flaky.test.mjs")}'`;
  const handles = `for (const n of [400, 401, 403, 404, 410, 429]) test("handles errors for HTTP " + n, () => {});`;
  writeFileSync(join(tmp, "flaky.test.mjs"), `import { appendFileSync, readFileSync } from "node:fs"; import { test } from "node:test";
    appendFileSync(new URL("tries", import.meta.url), "."); const tries = readFileSync(new URL("tries", import.meta.url), "utf8").length;
    ${handles} test("adds tax", () => { if (tries === 1) throw "wrong"; }); test("includes shipping", () => { if (tries === 2) throw "wrong"; });`);
  assert.equal((await run("reporter", { ci: node, ciCycles: 5 })).ciCycles, 3);
  // The same failure in a random order of the tests, and in another folder each time.
  writeFileSync(join(tmp, "wrong.test.mjs"), `import { test } from "node:test"; ${handles} test("adds tax", () => { throw "wrong"; });`);
  const random = `echo . >>"$HOME/seeds"; env -u NODE_TEST_CONTEXT node --test --test-reporter=spec --test-randomize --test-random-seed=$(wc -l <"$HOME/seeds") '${join(tmp, "wrong.test.mjs")}'`;
  await assert.rejects(run("random", { ci: random, ciCycles: 5 }), /no progress.*2\/5/);
  await assert.rejects(run("folder", { ci: 'cat "$(TMPDIR= mktemp -u)/prices.json"', ciCycles: 5 }), /no progress.*2\/5/);
});

test("an unchanged green checkpoint survives the loss of its temporary files, a new check still runs, and asking for CI again is no progress", async () => {
  const same = { ci: 'echo painted >> "$HOME/colors"' };
  const checkpoint = await run("green", same, () => {
    if (calls.length === 1) return { status: "ci" };
    if (calls.length === 2) {
      rmSync(process.env.TMPDIR, { recursive: true });
      mkdirSync(process.env.TMPDIR);
      return { status: "ci", checks: [{ command: "echo blue", why: "confirm colour" }] };
    }
    return {};
  });
  assert.equal(checkpoint.ciCycles, 1);
  assert.deepEqual(calls, ["coder-1", "coder-2", "coder-3", "reviewer-3", "summary"]);
  const logs = Array.from(review.matchAll(/Log in `([^`]+)`/g), ([, path]) => path);
  assert.deepEqual(logs.map((path) => readFileSync(path, "utf8")), ["", "blue\n"]);
  assert.equal(readFileSync(join(tmp, "colors"), "utf8"), "painted\n");
  await assert.rejects(run("stuck", same, () => ({ status: "ci" })), /no progress.*green/);
  assert.deepEqual(calls, ["coder-1", "coder-2", "coder-3", "summary"]);
});

// The checkout changes by `change` while the run waits for a slot in the pool `pool` for the `nth` time.
const meanwhile = async (pool, nth, change, action) => {
  const { within } = T3;
  let waits = 0;
  T3.within = (name, options, body) => {
    if (name === pool && ++waits === nth) change();
    return within(name, options, body);
  };
  try {
    return await action();
  } finally {
    T3.within = within;
  }
};
const strangers = {
  "a file": () => write(project, "personal", "notes"),
  "a commit": () => { write(project, "personal", "notes"); commit(project); },
  "a branch": () => git(project, "switch", "-qc", "personal-work"),
  "no branch": () => git(project, "switch", "-q", "--detach"),
};
const back = () => {
  git(project, "switch", "-q", "main");
  git(project, "reset", "-q", "--hard", "original");
  git(project, "clean", "-qf", "personal");
  if (git(project, "branch", "--list", "personal-work")) git(project, "branch", "-qD", "personal-work");
};

test("what somebody leaves in the checkout while a coder or CI waits for its slot stops the run before it, and no session commits it", async () => {
  git(project, "tag", "original");
  const swept = () => { git(project, "add", "."); if (git(project, "status", "--porcelain")) git(project, "commit", "-qm", "sweep"); };
  for (const [what, change] of Object.entries(strangers)) {
    // Before the first coder, before its CI, and before the coder that red CI starts.
    for (const [pool, nth, before] of [["loop-session", 1, []], ["project-ci", 1, ["coder-1"]], ["loop-session", 2, ["coder-1"]]]) {
      const id = `waiting-${what.replace(" ", "-")}-${pool}-${nth}`;
      await assert.rejects(meanwhile(pool, nth, change, () => run(id, { ci: "exit 1", ciCycles: 2 }, () => {
        swept();
        return {};
      })), pool === "project-ci" ? /Expected a clean main .*found/ : new RegExp(`Expected a clean main .*found .*Move your work away(?: and switch back to main)?, then run t3 workflow resume ${id}`), id);
      assert.deepEqual(calls, before, id);
      assert.equal(git(project, "log", "--all", "--format=%s", "--grep=sweep"), "", id);
      back();
    }
  }
});

test("a coder that replaces the base commit or switches the branch ends the run before any script", async () => {
  for (const [id, change, reason] of [
    ["amend", () => git(project, "commit", "--amend", "--allow-empty", "-qm", "rewrite base"), /^not passed: HEAD \w+ in \S+ does not descend from \w+/],
    ["side", () => git(project, "switch", "-qc", "side"), /^not passed: Expected main, found side/],
  ]) {
    await assert.rejects(run(id, { ci: 'touch "$HOME/unexpected"' }, () => (change(), {})), new RegExp(reason.source.slice(1)));
    assert.deepEqual([calls, records.get(`run-results/${id}`).disposition], [["coder-1", "summary"], "stopped"]);
    assert.match(records.get(`run-results/${id}`).outcome, reason);
    assert.throws(() => readFileSync(join(tmp, "unexpected")), { code: "ENOENT" });
  }
});

test("a gate or a requested check that switches the branch goes to the coder, and no other check runs there", async () => {
  for (const where of ["gate", "check"]) {
    const switchBranch = "git switch -qc moved-" + where;
    await run(where, { ci: `test -e ../moved-${where}-${made} || { touch ../moved-${where}-${made}; ${where === "gate" ? switchBranch : "true"}; }`, ciCycles: 2 }, () => calls.length > 1
      ? (git(project, "switch", "-q", "main"), {}) : { checks: [
        ...(where === "check" ? [{ command: switchBranch, why: "change branch" }] : []),
        { command: 'touch "$HOME/unexpected"', why: "must not run" },
      ] });
    assert.deepEqual(calls.filter((name) => name !== "summary"), ["coder-1", "coder-2", "reviewer-2"]);
    assert.throws(() => readFileSync(join(tmp, "unexpected")), { code: "ENOENT" });
  }
});

test("a gate the coder takes out of the commit ends the run after that round", async () => {
  await assert.rejects(run("removed", {}, () => {
    git(project, "rm", "-q", "--cached", "t3.json");
    write(project, ".gitignore", "t3.json\n");
    commit(project);
  }), /No CI command.*t3.json/s);
  assert.deepEqual(calls, ["coder-1", "summary"]);
});

test("a continuation can move the review base forward to the work of the run before, and never behind the base it was given", async () => {
  const before = git(project, "rev-parse", "HEAD");
  const base = commit(project);
  let head;
  await run("first", {}, () => {
    head = commit(project);
    return {};
  });
  assert.equal(records.get("review-loop/runs/first").base, base);
  commands.runs.first = { run: { workflow: "review-loop", status: "completed" }, steps: [] };
  await assert.rejects(run("back", { continue: "first", base: before }), /does not descend/);
  assert.deepEqual(calls, []);
  assert.ok(!records.has("review-loop/runs/back"));
  assert.equal((await run("forward", { continue: "first", base: head })).disposition, "passed");
  assert.equal(records.get("review-loop/runs/forward").base, head);
});

test("a loop pauses at its setup where the worktree that its parent lent is not the one there", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const { keepSettings } = await import("../support/records.mjs");
  const { replay } = await import("../support/runtime.mjs");
  const h = replay();
  keepSettings("program");
  records.set("worktrees" + project, ["program"]);
  records.set("children/review-loop/job", {parent:"program", id:"child", workflow:"review-loop", key:"job"});
  commands.runs.program = {run:{endedAt:null, status:"waiting"}, steps:[]};
  const parent = {run:"program", key:"job", tag:"m1", branch:"main", lender:"program/shop"};
  const play = () => h.run(loop.body({project, parent, task:"Work"}, {id:"child"}));
  await assert.rejects(play(), /was not created/);
  assert.deepEqual([h.journal.has("setup"), records.has("run-results/child")], [false,false]);
});

test("a loop pauses at its setup where somebody switched the worktree that its parent lent", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const { keepSettings } = await import("../support/records.mjs");
  const { provenTo } = await import("../support/repos.mjs");
  const { replay } = await import("../support/runtime.mjs");
  const h = replay();
  keepSettings("program");
  records.set("worktrees" + project, ["program"]);
  records.set("children/review-loop/job", { parent: "program", id: "child", workflow: "review-loop", key: "job" });
  commands.runs.program = { run: { endedAt: null, status: "waiting" }, steps: [] };
  const parent = { run: "program", key: "job", tag: "m1", branch: "main", lender: "program/shop" };
  provenTo(project, parent.lender);
  for (const how of [["-qc", "personal"], ["-q", "--detach"]]) {
    git(project, "switch", ...how);
    await assert.rejects(h.run(loop.body({ project, parent, task: "Work" }, { id: "child" })), /Expected a clean main in .*Move your work away and switch back to main, then run t3 workflow resume child/);
    assert.deepEqual([h.journal.has("setup"), records.has("run-results/child")], [false, false]);
  }
});

test("a loop pauses where somebody changed a file that it reads right after its setup", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const { beforeStep, replay } = await import("../support/runtime.mjs");
  code = () => ({});
  for (const [name, file, body] of [["ci-command", "t3.json", GATE + "\n"], ["budgets", "mise.toml", "[env"], ["gate-1", "t3.json", GATE + "\n"]]) {
    records.clear();
    const h = replay();
    beforeStep(name, () => write(project, file, body));
    await assert.rejects(h.run(loop.body({ project, task: "Work" }, { id: `read-${name}` })), /Expected .*Move your work away, then run t3 workflow resume read-/, name);
    assert.ok(!records.has(`run-results/read-${name}`), name);
    T3.step = step;
    git(project, "clean", "-qfd");
    git(project, "restore", ".");
  }
  records.clear();
  const h = replay();
  const { step: journalled } = T3;
  beforeStep("budgets", () => {
    T3.step = journalled;
    renameSync(project, `${project}.away`);
  });
  const away = () => h.run(loop.body({ project, task: "Work" }, { id: "away" }));
  await assert.rejects(away(), /The folder \S+ is gone\. Put it back there, then resume the run$/);
  mkdirSync(project);
  await assert.rejects(away(), /is no Git repository\. Put the one of the run back, then run t3 workflow resume away$/);
});

test("a loop judges the coder's commit, also where its CI went to another one and the run stopped before T3 had the result", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const { replay } = await import("../support/runtime.mjs");
  git(project, "tag", "baseline");
  let built;
  code = () => {
    if (built) return {}; // the played agent runs again with the loop
    built = true;
    write(project, "feature", "built");
    write(project, "t3.json", JSON.stringify({ scripts: [{ name: "ci", command: "git reset -q --hard baseline && test -f feature" }] }));
    commit(project);
    return {};
  };
  for (const stop of [false, true]) {
    records.clear();
    calls.length = 0;
    built = false;
    git(project, "reset", "-q", "--hard", "baseline");
    const h = replay();
    const lose = (go) => (name, ...rest) => Effect.flatMap(go(name, ...rest), (value) => stop && name === "ci-1" ? Effect.sync(() => {
      h.journal.delete(name);
      throw new Error("the server stopped");
    }) : Effect.succeed(value));
    T3.step = Object.assign(lose(T3.step), { try: lose(T3.step.try) });
    const go = () => h.run(loop.body({ project, task: "Work", ciCycles: 1 }, { id: `astray-${stop}` }));
    if (stop) await assert.rejects(go(), /the server stopped/);
    T3.step = h.step;
    await assert.rejects(go(), /CI limit reached/, String(stop));
    assert.match(JSON.stringify(h.journal.get("ci-1")), /git reset -q --hard baseline/);
    assert.ok(!calls.includes("reviewer-1"));
    T3.step = step;
  }
});

test("a loop takes the CI command and the budgets from behind the links that a project commits, also with `./` in them", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const { replay } = await import("../support/runtime.mjs");
  mkdirSync(join(project, "config"));
  renameSync(join(project, "t3.json"), join(project, "config/gate.json"));
  write(project, "config/budgets.toml", "[env]\nCI_BUDGET_SECONDS = 123\n");
  symlinkSync("./config/gate.json", join(project, "t3.json"));
  symlinkSync("./config/budgets.toml", join(project, "mise.toml"));
  commit(project);
  const h = replay();
  calls.length = 0;
  code = () => ({});
  assert.equal((await h.run(loop.body({ project, task: "Work" }, { id: "linked" }))).disposition, "passed");
  assert.deepEqual(calls, ["coder-1", "reviewer-1", "summary"]);
  assert.match(JSON.stringify(h.journal.get("budgets")), /ci: 123\b/);
});

test("the next loop of an epic goes on with an edit of `t3.json` that the one before had left without a commit", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const { keepSettings } = await import("../support/records.mjs");
  const { replay } = await import("../support/runtime.mjs");
  keepSettings("epic");
  commands.runs.epic = { run: { endedAt: null }, steps: [] };
  const parent = { run: "epic", tag: "epic/one", key: "epic/build/app", branch: "main", epic: { id: "one", repo: "app", working: ["app"], platform: project, gaps: [] } };
  T3.runs = () => Effect.succeed([]);
  const another = JSON.stringify({ scripts: [{ name: "ci", command: "echo another" }] });
  const play = (id, more, coder) => {
    code = coder;
    calls.length = 0;
    records.set(`children/review-loop/${parent.key}`, { parent: "epic", id, workflow: "review-loop", key: parent.key });
    records.set(`worktrees${project}`, ["epic"]);
    return replay().run(loop.body({ project, ciCycles: 1, parent, ...more }, { id }));
  };
  await assert.rejects(play("left", { task: "Change the check" }, () => (write(project, "t3.json", another), { requests: [] })), /CI limit|uncommitted/);
  assert.equal(git(project, "status", "--porcelain"), "M t3.json");
  commands.runs.left = { run: { runId: "left", workflow: "review-loop", status: "stopped", endedAt: "then" }, steps: [{ name: "onEnd", kind: "step", status: "completed" }] };
  assert.equal((await play("next", { continue: "left" }, () => (commit(project), { requests: [] }))).disposition, "passed");
  assert.deepEqual(calls.slice(0, 1), ["coder-2"]);
});

test("a loop keeps nothing of an edit or a commit that somebody takes back while it reads the CI command and the budgets", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; commands.on = null; });
  const { beforeStep, replay } = await import("../support/runtime.mjs");
  const others = JSON.stringify({ scripts: [{ name: "ci", command: "echo personal" }] });
  code = () => ({});
  write(project, "mise.toml", "[env]\nCI_BUDGET_SECONDS = 77\n");
  const head = commit(project);
  for (const [name, file, body] of [["ci-command", "t3.json", others], ["budgets", "mise.toml", "[env]\nCI_BUDGET_SECONDS = 1\n"], ["gate-1", "t3.json", others]]) for (const commits of [false, true]) {
    records.clear();
    const h = replay();
    beforeStep(name, () => {
      write(project, file, body);
      if (commits) {
        git(project, "add", file);
        git(project, "commit", "-qm", "docs: mine");
      }
      // The run looks at the checkout right after it has read the file.
      commands.on = (command, args) => {
        if (command !== "git" || !args.includes("--porcelain=v2")) return;
        commands.on = null;
        git(project, "reset", "-q", "--hard", head);
        git(project, "clean", "-qfd");
      };
    });
    await h.run(loop.body({ project, task: "Work" }, { id: `glimpse-${name}` }));
    assert.doesNotMatch(JSON.stringify([...h.journal.values()]), /personal|ci: 1\b/, name);
    assert.match(JSON.stringify(h.journal.get("budgets")), /ci: 77\b/);
    assert.equal(git(project, "rev-parse", "HEAD"), head);
    T3.step = step;
  }
});

test("a loop pauses at its setup where the worktree that its parent lent is gone or belongs to another repository, and later where it goes", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const { keepSettings } = await import("../support/records.mjs");
  const { provenTo } = await import("../support/repos.mjs");
  const { beforeStep, replay } = await import("../support/runtime.mjs");
  const h = replay();
  keepSettings("program");
  const worktree = join(tmp, `lent-${made}`);
  git(project, "worktree", "add", "-qb", "work", worktree);
  records.set("worktrees" + worktree, ["program"]);
  records.set("children/review-loop/job", { parent: "program", id: "child", workflow: "review-loop", key: "job" });
  commands.runs.program = { run: { endedAt: null, status: "waiting" }, steps: [] };
  const parent = { run: "program", key: "job", tag: "m1", branch: "work", lender: "program/shop" };
  const play = () => h.run(loop.body({ project, worktree, parent, task: "Work" }, { id: "child" }));
  const paused = async (why) => {
    await assert.rejects(play(), why);
    await assert.rejects(play(), /, then run t3 workflow resume child$/);
    assert.deepEqual([h.journal.has("setup"), records.has("run-results/child")], [false, false]);
  };
  renameSync(worktree, `${worktree}.away`);
  await paused(/Missing worktree \S+\. Put it back there, then run/);
  git(tmp, "clone", "-q", project, worktree);
  await paused(/is not a worktree of/);
  rmSync(worktree, { recursive: true });
  renameSync(`${worktree}.away`, worktree);
  provenTo(worktree, parent.lender);
  // An error of Git is none of the person who has the worktree.
  const { GIT_CONFIG_GLOBAL } = process.env;
  t.after(() => { process.env.GIT_CONFIG_GLOBAL = GIT_CONFIG_GLOBAL; });
  process.env.GIT_CONFIG_GLOBAL = join(tmp, "bad-config");
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[");
  const { placeOf } = await import("../../workflows/src/loop/setup.mjs");
  await assert.rejects(placeOf({ project, worktree, parent }, null, "child").run(), (cause) => /bad config/.test(cause.message) && !cause.forPerson);
  process.env.GIT_CONFIG_GLOBAL = GIT_CONFIG_GLOBAL;
  // They can also move it away right behind the setup.
  beforeStep("ci-command", () => {
    T3.step = step;
    renameSync(worktree, `${worktree}.away`);
  });
  await assert.rejects(play(), /Missing worktree .*, then run t3 workflow resume child$/);
  assert.equal(h.journal.has("ci-command"), false);
  renameSync(`${worktree}.away`, worktree);
  code = () => ({});
  assert.equal((await play()).disposition, "passed");
});

test("a change that spoils the laws right before a coder gets them pauses the loop", async (t) => {
  const { step, ask } = T3;
  const { beforeStep, refused, replay } = await import("../support/runtime.mjs");
  t.after(() => { Object.assign(T3, { step, ask }); commands.on = null; });
  T3.ask = () => assert.fail("asked the owner");
  const h = replay();
  beforeStep("coder-1/laws", () => {
    write(project, ".engineering-principles.toml", "[");
    commands.on = (file) => file === "claude" ? [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }] : file === "python3" ? refused("invalid laws") : undefined;
  });
  await assert.rejects(h.run(loop.body({ project, task: "Work" }, { id: "spoiled" })), /Expected a clean main in .*Move your work away, then run t3 workflow resume spoiled$/);
  assert.equal(records.has("run-results/spoiled"), false);
});

test("uncommitted work of the coder that somebody takes away before CI waits for a person, and never passes on the commit before it", async () => {
  const away = () => renameSync(join(project, "export.js"), join(tmp, "taken.js"));
  await assert.rejects(meanwhile("project-ci", 1, away, () => run("taken", {}, () => {
    write(project, "export.js", "export const price = 42");
    return {};
  })), /with 1 uncommitted paths as they were, found .* with 0 uncommitted paths\. Put the files of the run back, then run t3 workflow resume taken\. If the run can go on without them, first run t3 workflow store set 'accepted\/taken\/\w+' true$/);
  assert.deepEqual(calls, ["coder-1"]);
});

test("a change during or after the review waits for whoever made it, and the loop then passes", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const { beforeStep, replay } = await import("../support/runtime.mjs");
  code = () => ({});
  for (const when of ["tree-1", "result"]) {
    const h = replay();
    const { step: journalled } = T3;
    const play = () => h.run(loop.body({ project, task: "Work" }, { id: `late-${when}` }));
    beforeStep(when, () => {
      T3.step = journalled;
      write(project, "mine", "notes");
    });
    await assert.rejects(play(), new RegExp(`Expected a clean main in .*Move your work away, then run t3 workflow resume late-${when}$`));
    assert.equal(records.has(`run-results/late-${when}`), false);
    rmSync(join(project, "mine"));
    assert.equal((await play()).disposition, "passed");
    await loop.onEnd({ project, task: "Work" }, { id: `late-${when}`, outcome: "completed" }).run();
    T3.step = step;
  }
});
