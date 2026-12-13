// Stand verdicts, retries and settlement using a disposable repository with its own stack scripts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fakeAgent, fakeStart, fakeStep, records, validate } from "./test-runtime.mjs";

let steps = new Set(); // the names of a run's steps, each used once
let cut;
let beforeStep;
const step = (name, _options, body) => Effect.promise(() => {
  assert.ok(!steps.has(name), `two steps ${name}`);
  steps.add(name);
  beforeStep?.(name);
  return name === cut ? { said: "timeout", code: 124, timedOut: true, tail: "time limit" } : body.run();
});
let brief;
let qa = []; // the checks QA gives
let loops = {}; // a loop by its step: what it does in the repository, and whether it passes
const built = [{ id: "b4", key: "p/m4", workflow: "review-loop" }]; // the runs that built the program's milestones
let started = {}; // the input each was started with
Object.assign(T3, {
  step: fakeStep(step),
  agent: fakeAgent((_, session) => {
    brief = session.brief;
    const folder = /file under `([^`]+)`/.exec(brief)[1];
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "export.txt"), "CSV\n");
    return { outcome: "done", value: { checks: qa, report: "" } };
  }),
  runs: ({ workflow }) => Effect.succeed(built.filter((r) => r.workflow === workflow).reverse()),
  start: fakeStart(({ name: workflow }, input, { key }) => {
    const name = key.split("/").at(-1);
    started[name] = input;
    built.push({ id: name, key, workflow, title: name, status: "completed", endedAt: "then" });
    const passed = loops[name]();
    records.set(`run-results/${name}`, {
      disposition: passed ? "passed" : "stopped", outcome: "its end", score: null, summary: `Report from ${name}`,
      worktree: input.worktree, branch: git("branch", "--show-current"), head: name === "e2e-write-12" ? "other" : git("rev-parse", "HEAD"),
    });
    return { runId: name };
  }),
});
const { checkOf, verdictOf } = await import("./program-stand.mjs");
const { addresses, bare } = await import("./program-stack.mjs");
const { settle } = await import("./program-merge.mjs");
const { setupOf } = await import("./program-places.mjs");
const { resumeOf } = await import("./program-resume.mjs");

const scenarios = [{ id: "export", action: "Export orders" }];
const states = (...all) => all.map((state) => ({ id: "export", expected: "e", state, seen: "s", bytes: state === "blocked" ? 0 : 4, shot: state === "blocked" ? "" : "export.txt" }));
assert.equal(verdictOf(states("pass", "pass")), "pass");
assert.equal(verdictOf(states("pass", "blocked", "fail")), "fail");
assert.equal(verdictOf(states("pass", "blocked")), "blocked");
assert.equal(verdictOf([]), "blocked");

const { E2ERun } = await import("./program-keys.mjs");
const validateRun = (run) => validate(E2ERun, run);
for (const names of [undefined, [], ["export", " "]])
  assert.match(validateRun({ mode: "named", names }), /at least one test name/);
for (const mode of ["none", "all"]) {
  assert.match(validateRun({ mode, names: ["export"] }), /Omit names/);
  assert.equal(validateRun({ mode }), true);
}
assert.equal(validateRun({ mode: "named", names: ["export"] }), true);

const tmp = mkdtempSync(join(tmpdir(), "program-stand-"));
const root = join(tmp, "o", "product");
mkdirSync(root, { recursive: true });
const { readPrompts } = await import("./shell.mjs");
const { qa: qaPrompt } = await readPrompts(new URL("../program/", import.meta.url), ["qa"]).run();
const home = mkdtempSync(join(tmpdir(), "program-home-")); // where the program's worktrees go
process.env.TMPDIR = tmp;
process.env.HOME = home;
const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const commit = (file, text) => (writeFileSync(join(root, file), text), git("add", "-A"), git("commit", "-qm", file), git("rev-parse", "HEAD"));
const scripts = (all) => commit("t3.json", JSON.stringify({ scripts: Object.entries({ ci: "true", ...all }).map(([name, command]) => ({ name, command })) }));
const id = tmp.split("-").at(-1); // names the files the stands leave in the temporary folder
// A run's context for milestone `n`, its branch checked out with the stack scripts `all`, and the build it ended with.
const run = (n, milestone, all) => {
  steps = new Set();
  started = {};
  git("switch", "-q", "program/p");
  git("switch", "-qc", `milestone/${id}-m${n}`);
  const head = scripts({ ...all, m: `${n}` });
  const prompts = { qa: qaPrompt, e2e: "", "e2e-red": "", "stand-red": "" };
  const c = { input: { root }, run: { id: `run${n}` }, id: "p", branch: "program/p", n, m: `m${n}`, headline: "h", issue: null, ticket: null, setup: { places: { root }, repos: {} }, milestone: { title: "t", task: "", ...milestone }, prompts, shows: [], heads: [] };
  return { c, stored: { disposition: "passed", outcome: "built", branch: `milestone/${id}-m${n}`, repos: [{ repo: "root", path: root, worktree: root, head }], summary: "" } };
};
const check = ({ c, stored }, build) => checkOf(c, { runId: "b" }, stored, build).run();

try {
  git("init", "-q", "-b", "program/p");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  records.set("program/p/bases", { root: { path: ".", head: commit("f", "0") } });

  for (const [n, name] of [[17, "stack-up"], [18, "stack-down"]]) {
    await assert.rejects(check(run(n, { qa: scenarios }, { [name]: "touch unexpected" })), /stack-up and stack-down/);
    assert.ok(!existsSync(join(root, "unexpected")));
  }

  // A root without `stack-up`: the tests to write are written, and QA asked for is a milestone not checked.
  loops = { "e2e-write-1": () => true };
  let at = run(1, { qa: scenarios, e2e: { write: "a test", run: { mode: "none" } } }, {});
  let end = await check(at);
  assert.ok("e2e-write-1" in started);
  assert.match(end.blocked, /stack-up/);
  assert.deepEqual(end.deferred, { qa: scenarios });
  at = run(2, { e2e: { write: "a test", run: { mode: "none" } } }, {});
  loops = { "e2e-write-2": () => true };
  end = await check(at);
  assert.deepEqual([end.failed, end.blocked], [false, null]);

  at = run(40, { qa: scenarios }, { "stack-up": "false", "stack-down": "true" });
  loops = { "stand-fix-40-1": () => (git("switch", "-qc", "personal-work"), commit("private", "personal"), false) };
  await assert.rejects(check(at), /personal-work/);
  assert.equal(started["stand-fix-40-1"].branch, at.stored.branch);
  assert.equal(git("branch", "--show-current"), "personal-work");

  // A full run discovers the suite on the built branch, including changes after the plan.
  at = run(28, { e2e: { write: "add import", run: { mode: "all" } } }, {
    "stack-up": "true", "stack-down": "true",
    "stack-e2e": `sh -c 'if test "$#" = 0; then cat suite; else echo "$@"; fi' sh`,
  });
  at.stored.repos[0].head = commit("suite", "export");
  loops = { "e2e-write-28": () => (commit("suite", "export-csv import"), true) };
  end = await check(at);
  assert.deepEqual([end.failed, end.blocked], [false, null]);
  assert.match(at.c.shows.at(-1), /ran all tests and exited 0\.\n\nexport-csv import/);

  // A repair that did not pass its review is neither run nor merged automatically.
  loops = {
    "e2e-write-3": () => true,
    "e2e-fix-3-1": () => (commit("green", "1"), false),
  };
  at = run(3, { e2e: { write: "a test", run: { mode: "named", names: ["a"] } } }, { "stack-up": "true", "stack-down": "true", "stack-e2e": "test -e green #" });
  at.c.input.epic = { ciCycles: 6, reviews: 2 };
  let builds = 0;
  end = await check(at, (_, __, last) => Effect.sync(() => (builds++, last)));
  assert.equal(builds, 0);
  assert.ok(!steps.has("e2e-3-1-again"));
  for (const { ciCycles, reviews } of Object.values(started))
    assert.deepEqual({ ciCycles, reviews }, at.c.input.epic);
  assert.equal(end.stored.disposition, "stopped");
  assert.equal(end.stored.repos[0].head, git("rev-parse", "HEAD"));
  assert.deepEqual([end.failed, end.blocked], [false, null]);
  assert.deepEqual(end.deferred, { e2e: { write: "", run: { mode: "named", names: ["a"] } } });

  // A stopped writer keeps its commit for an explicit decision, never as a stand failure.
  loops = { "e2e-write-10": () => (commit("unfinished", "work"), false) };
  at = run(10, { e2e: { write: "a test", run: { mode: "none" } } }, {});
  end = await check(at);
  assert.equal(end.stored.disposition, "stopped");
  assert.equal(end.stored.repos[0].head, git("rev-parse", "HEAD"));
  assert.equal(end.failed, false);
  assert.deepEqual(end.deferred, { e2e: { write: "a test", run: { mode: "none" } } });
  const programHead = git("rev-parse", "program/p");
  let askedForStopped = false;
  const stopped = await settle({
    ...at.c, where: "", stored: end.stored,
    passed: false, fell: false, blocked: null, round: 0, shown: end.shown, outcome: "stopped",
    publish: () => Effect.succeed(""), status: () => Effect.void,
    asking: (_, spec) => Effect.sync(() => {
      askedForStopped = true;
      assert.deepEqual(spec.choices.map((x) => x.value), ["merge", "drop", "stop"]);
      return { value: { choice: "drop", reason: "" } };
    }),
  }).run();
  assert.equal(stopped.choice, "drop");
  assert.equal(askedForStopped, true);
  assert.equal(git("rev-parse", "program/p"), programHead);

  // A stopped writer or repair must not offer a dirty milestone, with or without a live stand.
  for (const [n, failed] of [[35, "e2e-write-35"], [36, "e2e-fix-36-1"], [37, "stand-fix-37-1"]]) {
    at = run(n, { e2e: { write: "write tests", run: { mode: "all" } } },
      { "stack-up": n === 37 ? "false" : "true", "stack-down": "true", "stack-e2e": "false" });
    loops = { [`e2e-write-${n}`]: () => true, [failed]: () => (writeFileSync(join(root, "pending"), "work"), false) };
    end = await check(at);
    assert.equal(end.stored.disposition, "stopped");
    assert.ok(end.shown);
    const result = await settle({
      ...at.c, ...end, passed: false, fell: false, round: 0, outcome: "stopped",
      publish: () => Effect.succeed(""), status: () => Effect.void, end: () => Effect.succeed("stop"),
      asking: (_, spec, privateText) => Effect.sync(() => {
        assert.deepEqual(spec.choices.map((x) => x.value), ["drop", "stop"]);
        assert.match(privateText, /1 uncommitted paths/);
        return { value: { choice: "merge" } };
      }),
    }).run();
    assert.equal(result, "stop");
    assert.equal(git("rev-parse", "program/p"), programHead);
    assert.equal(git("stash", "list"), "");
    assert.equal(readFileSync(join(root, "pending"), "utf8"), "work");
    rmSync(join(root, "pending"));
  }

  // A writer can add the stand and a repair can replace both its start and its stop.
  loops = {
    "e2e-write-11": () => (scripts({ "stack-up": "exit 1", "stack-down": 'touch "$TMPDIR/old-down"' }), true),
    "stand-fix-11-1": () => (assert.ok(existsSync(join(tmp, "old-down"))), scripts({ "stack-up": 'touch "$TMPDIR/new-up"', "stack-down": "true" }), true),
  };
  at = run(11, { qa: scenarios, e2e: { write: "a test", run: { mode: "none" } } }, {});
  qa = states("pass");
  end = await check(at);
  assert.equal(end.failed, false);
  assert.ok(existsSync(join(tmp, "old-down")));
  assert.ok(existsSync(join(tmp, "new-up")));
  assert.ok(!steps.has("e2e-11-1"));

  loops = { "e2e-write-12": () => true };
  at = run(12, { e2e: { write: "a test", run: { mode: "none" } } }, {});
  end = await check(at);
  assert.equal(end.stored.disposition, "stopped");
  assert.match(at.c.shows[0], /reviewed head other differs/);

  // A failed teardown leaves the original stop command and evidence intact. It cannot start the repaired stand.
  at = run(15, { qa: scenarios }, { "stack-up": "exit 1", "stack-down": "exit 3" });
  loops = { "stand-fix-15-1": () => (scripts({ "stack-up": "true", "stack-down": "true" }), true) };
  await assert.rejects(check(at), /did not stop: .* exited 3/);
  assert.ok(steps.has("stand-down-15-1-red/retry"));
  assert.ok(!started["stand-fix-15-1"]);
  assert.equal(records.get(`stands/run15/${id}-m15`).down, "exit 3");
  assert.ok(!steps.has("stand-up-15-1-again"));

  // A repair can remove the runner itself. Missing tests leave the stand unchecked.
  at = run(16, { e2e: { write: "a test", run: { mode: "named", names: ["export"] } } }, { "stack-up": "true", "stack-e2e": "false", "stack-down": "true" });
  loops = { "e2e-write-16": () => true, "e2e-fix-16-1": () => (scripts({ "stack-up": "true", "stack-down": "true" }), true) };
  end = await check(at);
  assert.match(end.blocked, /no stack-e2e/);
  assert.equal(end.failed, false);

  // A prerequisite the code cannot supply goes to the owner on the first failure, including on a preview.
  for (const [n, script, scenario] of [
    [23, "stack-build", "retry"],
    [24, "stack-up", "changed"],
    [25, "stack-e2e", "retry"],
    [26, "stack-up", "preview"],
    [27, "stack-up", "replay"],
  ]) {
    const preview = scenario === "preview";
    const ready = join(tmp, `ready-${n}`);
    const needs = "Grant test access at https://example.org/settings";
    const head = git("rev-parse", "program/p");
    at = run(n, preview ? {} : { e2e: { write: "export", run: { mode: "all" } } }, {
      "stack-build": "exit 1", "stack-up": "echo private-login", "stack-down": "true", "stack-e2e": "true",
      [script]: `test -e '${ready}' || { echo '${needs}' >&2; exit 75; }`,
    });
    at.c.input.autoMerge = !preview && scenario !== "changed";
    loops = { [`e2e-write-${n}`]: () => true };
    const ask = async (round, choice) => {
      let asked = false;
      const result = await settle({
        ...at.c, ...end, where: "", passed: !end.blocked, fell: !!end.blocked, round, outcome: "checked",
        publish: () => Effect.succeed(""), status: () => Effect.void,
        end: (reason) => Effect.succeed({ choice: "stop", reason }),
        asking: (name, spec, details) => Effect.sync(() => {
          asked = true;
          assert.ok(!records.has(`stands/run${n}/${id}-m${n}`));
          assert.equal(name, `owner-merge-${n}${round ? "-again" + round : ""}`);
          assert.deepEqual(spec.choices.map((x) => x.value), ["again", "stop"]);
          assert.ok(spec.why.includes(script) && spec.why.includes("75"));
          const facts = spec.facts.join("\n");
          assert.ok(!facts.includes(needs) && details.includes(needs) && facts.includes(at.stored.repos[0].head));
          assert.ok(!facts.includes("private-login"));
          return choice ? { value: { choice } } : null;
        }),
      }).run();
      assert.ok(asked);
      assert.equal(result.choice, choice ?? "stop");
      if (choice === "again") end.next.pinned = result.pinned;
      assert.equal(git("rev-parse", "program/p"), head);
      assert.equal(records.has(`program/p/m${n}`), false);
      assert.equal(records.has(`stands/run${n}/${id}-m${n}`), false);
    };
    const retry = () => checkOf(at.c, end.built, end.stored, null, end.next).run();
    end = await check(at);
    if (script === "stack-build") {
      assert.deepEqual(started, {});
      assert.ok(!steps.has(`stand-up-${n}-1`));
    }
    await ask(0, "again");
    if (scenario === "changed") {
      commit("unexpected", "new commit while waiting");
      await assert.rejects(retry(), /Expected a clean milestone/);
      assert.ok(!steps.has(`stand-up-${n}-2`));
      continue;
    }
    if (scenario === "replay") {
      // On replay the stack step may already be in the journal when stack-up resumes.
      beforeStep = (name) => {
        if (name === `stand-up-${n}-2`) commit("moved", "changed since stand configuration");
      };
      await assert.rejects(retry(), /Expected a clean milestone/);
      beforeStep = undefined;
      assert.ok(!records.has(`stands/run${n}/${id}-m${n}`));
      continue;
    }
    if (preview) {
      end = await retry();
      await ask(1, null);
      continue;
    }
    writeFileSync(ready, "");
    end = await retry();
    assert.deepEqual([end.failed, end.blocked, end.next.reworks], [false, null, 0]);
    assert.equal(end.stored.repos[0].head, at.stored.repos[0].head);
    assert.deepEqual(Object.keys(started), Object.keys(loops));
    assert.equal((await settle({ ...at.c, ...end, passed: true, fell: false, round: 1, outcome: "passed" }).run()).choice, "merge");
    assert.equal(git("rev-parse", "program/p"), at.stored.repos[0].head);
  }

  // Normal checks, too, can resume after the stack step has been journalled.
  for (const [n, stage] of [[31, "stand-build"], [32, "stand-up"], [33, "e2e"], [34, "qa-end"]]) {
    at = run(n, { qa: scenarios, e2e: { write: "", run: { mode: "all" } } },
      { "stack-up": "true", "stack-build": "true", "stack-e2e": "true", "stack-down": "true" });
    beforeStep = (name) => {
      if (name === `${stage}-${n}-1`) commit("moved", "changed since stand configuration");
    };
    await assert.rejects(check(at), /Expected a clean milestone/);
    beforeStep = undefined;
    assert.ok(!steps.has(`shots-${n}-1`));
    const { stopStands } = await import("./program-stack.mjs");
    await stopStands(at.c.run.id).run();
  }

  // A moved checkout cannot stand in for the reviewed build.
  at = run(13, { qa: scenarios }, { "stack-up": "true", "stack-down": "true" });
  commit("after", "unreviewed");
  await assert.rejects(check(at), /Expected a clean milestone/);
  assert.ok(!steps.has("stand-up-13-1"));

  // "again" allows owner commits onto the stand. They still need a decision with the exact diff.
  at = run(14, { qa: scenarios }, { "stack-up": "true", "stack-down": "true" });
  const before = at.stored.repos[0].head;
  const repair = commit("manual", "owner repair");
  end = await checkOf(at.c, { runId: "b" }, at.stored, null, { k: 1, writer: null, reworks: 0 }).run();
  assert.equal(end.failed, false);
  assert.equal(end.blocked, null);
  const merging = settle({
    ...at.c, stored: end.stored, passed: true, fell: false, round: 1, shown: end.shown, changes: end.next.changes,
    outcome: "checked again", publish: () => Effect.succeed(""), status: () => Effect.void,
    asking: (name, spec) => Effect.sync(() => {
      assert.equal(name, "owner-merge-14-again1");
      assert.ok(spec.facts.join("\n").includes(`root: ${before} → ${repair}`));
      commit("later", "after the owner saw the diff");
      return { value: { choice: "merge" } };
    }),
  });
  const saved = git("rev-parse", "program/p");
  await assert.rejects(merging.run(), /expected milestone.*found/);
  assert.equal(git("rev-parse", "program/p"), saved);
  assert.notEqual(git("rev-parse", at.stored.branch), repair);

  // The line a loop is given runs a command as the stand does, without the variables of its own shell.
  process.env.ONLY_HERE = "1";
  const stand = { env: { PATH: process.env.PATH, EPIC_ID: "it's" } };
  assert.equal(execFileSync("sh", ["-c", `${bare(stand)} 'echo "$EPIC_ID" "\${ONLY_HERE-none}" "$@"' sh 'a b'`], { encoding: "utf8" }), "it's none a b\n");

  // Neither the owner's drop nor an automatic merge can hand off a live stand.
  for (const [n, choice] of [[19, "drop"], [20, "merge"]]) {
    const calls = join(tmp, `calls-${n}`);
    const before = git("rev-parse", "program/p");
    at = run(n, { qa: scenarios }, { "stack-up": `echo up >> '${calls}'`, "stack-down": `echo down >> '${calls}'; exit 3` });
    qa = states("pass");
    end = await check(at);
    const attempt = settle({
      ...at.c, stored: end.stored, passed: choice === "merge", fell: false, blocked: null, round: 0, shown: end.shown,
      publish: () => Effect.succeed(""), status: () => Effect.void, asking: () => Effect.succeed({ value: { choice } }),
    });
    await assert.rejects(attempt.run(), /did not stop: .* exited 3/);
    assert.equal(readFileSync(calls, "utf8"), "up\ndown\ndown\n");
    assert.equal(git("branch", "--show-current"), end.stored.branch);
    assert.equal(git("rev-parse", "program/p"), before);
    assert.ok(!records.has(`program/p/m${n}`));
    assert.ok(records.has(`stands/run${n}/${id}-m${n}`));
  }

  // The first milestone that falls on its stand is merged unasked; the next one that does goes to the owner.
  const asked = [];
  const settled = async (n, checks, plan = { qa: scenarios }) => {
    at = run(n, plan, { "stack-up": "true", "stack-e2e": "true", "stack-down": n === 4 ? `test -e '${tmp}/retry' || { touch '${tmp}/retry'; exit 3; }` : "true" });
    if (n === 5) {
      const api = join(tmp, "o", "api");
      git("clone", "-q", "-b", "program/p", root, api);
      at.c.setup.places.api = at.c.setup.repos.api = api;
    }
    qa = checks;
    end = await check({ ...at, stored: { ...at.stored, rest: "a part" } });
    assert.ok(brief.includes("program/p..HEAD"));
    assert.ok(brief.includes(root));
    if (n === 5) assert.ok(brief.includes(at.c.setup.places.api));
    return settle({
      ...at.c, branch: "program/p", where: "", stored: end.stored, passed: !end.failed && !end.blocked, fell: end.failed || end.blocked !== null,
      blocked: end.blocked, deferred: end.deferred, round: 0, shown: end.shown, outcome: "its outcome", publish: () => Effect.succeed(""), status: () => Effect.void,
      asking: (name, spec) => Effect.sync(() => (asked.push([name, [spec.decide, spec.why, ...spec.facts].join("\n")]), { value: { choice: "drop", reason: "not worth it" } })),
    }).run();
  };
  assert.equal((await settled(4, states("fail"))).choice, "merge");
  assert.deepEqual(asked, []);
  assert.equal(git("rev-parse", "program/p"), git("rev-parse", `milestone/${id}-m4`));
  assert.equal(records.get("program/p/m4").fell, true);
  assert.match(at.c.heads.at(-1), /Cleanup succeeded on retry/);
  assert.ok(!records.has(`stands/run4/${id}-m4`));
  // A run that goes on with the program gives its architect what the run that settled the milestone gives the next.
  const goesOn = () => resumeOf("p", "program/p", root, undefined, null, [], "resume").run();
  let resumed = await goesOn();
  assert.equal(resumed.milestone, 5);
  assert.deepEqual(resumed.deferred, { qa: scenarios });
  assert.match(resumed.report, /^Milestone 4, "t": its outcome\. It is merged[^]*left out[^]*a part[^]*What its stand showed:[^]*falls short[^]*did not stop/);
  const dropped = await settled(5, []);
  assert.equal(dropped.choice, "drop");
  assert.equal(dropped.deferred, null);
  assert.match(dropped.report, /The owner dropped it[^]*The owner said: not worth it/);
  assert.doesNotMatch(dropped.report, /a part/);
  // So does one that plans a milestone again, of the one before it.
  built.push({ id: "b6", key: "p/m6", workflow: "review-loop", status: "cancelled" });
  git("switch", "-q", "--detach");
  resumed = await goesOn();
  assert.deepEqual([resumed.milestone, resumed.attempt], [6, 2]);
  assert.ok(resumed.report.endsWith(dropped.report));
  await setupOf(root, "program/p", undefined, "resume", resumed).run();
  git("worktree", "remove", "--force", join(home, ".t3", "worktrees", basename(root), "program-p"));
  assert.equal(asked[0][0], "owner-merge-5");
  assert.match(asked[0][1], /could not be checked: QA gave no result[^]*The stand of milestone 4/);
  assert.deepEqual([records.get("program/p/m5").fell, git("rev-parse", "program/p")], [true, git("rev-parse", `milestone/${id}-m4`)]);
  // One that holds in between is merged, and the count begins anew.
  assert.equal((await settled(6, states("pass"))).choice, "merge");
  const mixed = await settled(7, [...states("pass"), { ...states("blocked")[0], id: "csv" }],
    { qa: [...scenarios, { id: "csv", action: "Download CSV" }], e2e: { write: "", run: { mode: "all" } } });
  assert.equal(mixed.choice, "merge");
  assert.deepEqual(mixed.deferred, { qa: [{ id: "csv", action: "Download CSV" }] });
  assert.equal(asked.length, 1);

  // QA sends a build back. Only the new epic changes branches under the test writer.
  for (const [n, epic] of [[21, true], [22, false]]) {
    at = run(n, { task: "Export orders", qa: scenarios, e2e: { write: "Check CSV", run: { mode: "named", names: ["export"] } } }, {
      "stack-up": "true", "stack-down": "true",
      "stack-e2e": "test ! -e rebuilt || test -e repaired || { echo 'columns differ'; exit 1; } #",
    });
    at.c.prompts["e2e-red"] = readFileSync(new URL("../program/e2e-red.md", import.meta.url), "utf8");
    if (epic) {
      at.stored.branch = "epic/A";
      git("switch", "-qc", at.stored.branch);
    }
    qa = states("fail");
    const writer = `e2e-write-${n}`;
    const fix = `e2e-fix-${n}-2`;
    const branch = epic ? "epic/B" : at.stored.branch;
    let base;
    loops = {
      [writer]: () => (commit("scenario", "CSV"), true),
      [fix]: () => {
        assert.equal(git("branch", "--show-current"), branch);
        assert.equal(git("show", "HEAD:scenario"), "CSV");
        commit("repaired", "test repair");
        return true;
      },
    };
    end = await check(at, (suffix, report, { stored }) => Effect.sync(() => {
      assert.equal(suffix, "/qa1");
      assert.match(report, /QA 1: ❌/);
      if (epic) git("switch", "-qc", branch, stored.branch);
      base = commit("rebuilt", "QA repair");
      qa = states("pass");
      return { built: { runId: "rebuilt" }, stored: { ...stored, branch, summary: "CSV updated", repos: [{ ...stored.repos[0], head: base }] } };
    }));
    assert.deepEqual(Object.keys(started), [writer, fix]);
    assert.equal(started[fix].base, base);
    assert.ok(brief.includes(addresses(end.shown.stand)));
    assert.doesNotMatch(brief, /stack-up\.log|before-after/);
    assert.match(started[fix].task, /stack-e2e exited 1\.[^]*columns differ/);
    assert.ok(!started[fix].task.includes(addresses(end.shown.stand)));
    assert.ok(started[fix].task.includes("'export'"));
    if (epic) {
      assert.ok(!("continue" in started[fix]));
      for (const detail of ["Export orders", "Check CSV", `Report from ${writer}`, "CSV updated", "stand-B/21-2/stack-e2e.log"])
        assert.ok(started[fix].task.includes(detail), detail);
    } else assert.equal(started[fix].continue, writer);
    assert.ok(steps.has(`e2e-${n}-2-again`));
    assert.deepEqual([end.stored.branch, end.stored.disposition, end.failed, end.blocked], [branch, "passed", false, null]);
  }

  // An interrupted check gives no verdict on the work. Neither the start nor the tests get a repair loop.
  for (const [n, stepName] of [[8, "stand-up-8-1"], [9, "e2e-9-1"]]) {
    cut = stepName;
    at = run(n, { e2e: { write: "a test", run: { mode: "named", names: ["a"] } } }, { "stack-up": "true", "stack-down": "true", "stack-e2e": "true" });
    loops = { [`e2e-write-${n}`]: () => true };
    end = await check(at);
    assert.equal(end.failed, false);
    assert.ok(end.blocked);
    assert.match(at.c.shows.at(-1), /time limit/);
    assert.deepEqual(Object.keys(started), Object.keys(loops));
  }
} finally {
  rmSync(tmp, { recursive: true });
  rmSync(home, { recursive: true });
}
console.log("ok");
