// What the check of a stand gives: its verdicts, and what its writers and repairs do to it (lib/test-stand.mjs).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { records, validate } from "../support/runtime.mjs";
import { brief, check, cleanup, commit, git, id, play, root, run, scenarios, scripts, started, states, steps, tmp } from "../support/stand.mjs";

after(cleanup);
const { verdictOf } = await import("../../workflows/src/program/stand.mjs");
const { addresses, bare } = await import("../../workflows/src/program/stack.mjs");
let at, end;

test("the verdict of QA is its worst check, and no check at all is a blocked one", () => {
  assert.equal(verdictOf(states("pass", "pass")), "pass");
  assert.equal(verdictOf(states("pass", "blocked", "fail")), "fail");
  assert.equal(verdictOf(states("pass", "blocked")), "blocked");
  assert.equal(verdictOf([]), "blocked");
});

test("a run of the tests names its tests in the mode `named` and in no other", async () => {
  const { E2ERun } = await import("../../workflows/src/program/keys.mjs");
  const validateRun = (run) => validate(E2ERun, run);
  for (const names of [undefined, [], ["export", " "]])
    assert.match(validateRun({ mode: "named", names }), /at least one test name/);
  for (const mode of ["none", "all"]) {
    assert.match(validateRun({ mode, names: ["export"] }), /Omit names/);
    assert.equal(validateRun({ mode }), true);
  }
  assert.equal(validateRun({ mode: "named", names: ["export"] }), true);
});

test("a stand needs both stack-up and stack-down, and starts neither without the other", async () => {
  for (const [n, name] of [[17, "stack-up"], [18, "stack-down"]]) {
    await assert.rejects(check(run(n, { qa: scenarios }, { [name]: "touch unexpected" })), /stack-up and stack-down/);
    assert.ok(!existsSync(join(root, "unexpected")));
  }
});

test("a root without stack-up: the tests to write are written, and QA that was asked for leaves the milestone not checked", async () => {
  play.loops = { "e2e-write-1": () => true };
  at = run(1, { qa: scenarios, e2e: { write: "a test", run: { mode: "none" } } }, {});
  end = await check(at);
  assert.ok("e2e-write-1" in started);
  assert.match(end.blocked, /stack-up/);
  assert.deepEqual(end.deferred, { qa: scenarios });
  at = run(2, { e2e: { write: "a test", run: { mode: "none" } } }, {});
  play.loops = { "e2e-write-2": () => true };
  end = await check(at);
  assert.deepEqual([end.failed, end.blocked], [false, null]);
});

test("a repair of the start that leaves the checkout on another branch stops the check", async () => {
  at = run(40, { qa: scenarios }, { "stack-up": "false", "stack-down": "true" });
  play.loops = { "stand-fix-40-1": () => (git("switch", "-qc", "personal-work"), commit("private", "personal"), false) };
  await assert.rejects(check(at), /personal-work/);
  assert.equal(started["stand-fix-40-1"].branch, at.stored.branch);
  assert.equal(git("branch", "--show-current"), "personal-work");
});

test("a full run finds the suite on the built branch, with what changed after the plan", async () => {
  at = run(28, { e2e: { write: "add import", run: { mode: "all" } } }, {
    "stack-up": "true", "stack-down": "true",
    "stack-e2e": `sh -c 'if test "$#" = 0; then cat suite; else echo "$@"; fi' sh`,
  });
  at.stored.repos[0].head = commit("suite", "export");
  play.loops = { "e2e-write-28": () => (commit("suite", "export-csv import"), true) };
  end = await check(at);
  assert.deepEqual([end.failed, end.blocked], [false, null]);
  assert.match(at.c.shows.at(-1), /ran all tests and exited 0\.\n\nexport-csv import/);
});

test("a repair that did not pass its review is neither run nor merged unasked", async () => {
  play.loops = {
    "e2e-write-3": () => true,
    "e2e-fix-3-1": () => (commit("green", "1"), false),
  };
  at = run(3, { e2e: { write: "a test", run: { mode: "named", names: ["a"] } } }, { "stack-up": "true", "stack-down": "true", "stack-e2e": "test -e green #" });
  at.c.input.epic = { ciCycles: 6, reviews: 2 };
  end = await check(at); // without a `build`: a milestone built again would fail here
  assert.ok(!steps.has("e2e-3-1-again"));
  for (const { ciCycles, reviews } of Object.values(started))
    assert.deepEqual({ ciCycles, reviews }, at.c.input.epic);
  assert.equal(end.stored.disposition, "stopped");
  assert.equal(end.stored.repos[0].head, git("rev-parse", "HEAD"));
  assert.deepEqual([end.failed, end.blocked], [false, null]);
  assert.deepEqual(end.deferred, { e2e: { write: "", run: { mode: "named", names: ["a"] } } });
});

test("a writer can add the stand, and a repair can replace both its start and its stop", async () => {
  play.loops = {
    "e2e-write-11": () => (scripts({ "stack-up": "exit 1", "stack-down": 'touch "$TMPDIR/old-down"' }), true),
    "stand-fix-11-1": () => (assert.ok(existsSync(join(tmp, "old-down"))), scripts({ "stack-up": 'touch "$TMPDIR/new-up"', "stack-down": "true" }), true),
  };
  at = run(11, { qa: scenarios, e2e: { write: "a test", run: { mode: "none" } } }, {});
  play.qa = states("pass");
  end = await check(at);
  assert.equal(end.failed, false);
  assert.ok(existsSync(join(tmp, "old-down")));
  assert.ok(existsSync(join(tmp, "new-up")));
  assert.ok(!steps.has("e2e-11-1"));
});

test("a writer whose reviewed head is not the one of its checkout stops the build", async () => {
  play.loops = { "e2e-write-12": () => true };
  at = run(12, { e2e: { write: "a test", run: { mode: "none" } } }, {});
  end = await check(at);
  assert.equal(end.stored.disposition, "stopped");
  assert.match(at.c.shows[0], /reviewed head other differs/);
});

test("a teardown that failed keeps the first stop command and its evidence, and never starts the repaired stand", async () => {
  at = run(15, { qa: scenarios }, { "stack-up": "exit 1", "stack-down": "exit 3" });
  play.loops = { "stand-fix-15-1": () => (scripts({ "stack-up": "true", "stack-down": "true" }), true) };
  await assert.rejects(check(at), /did not stop: .* exited 3/);
  assert.ok(steps.has("stand-down-15-1-red/retry"));
  assert.ok(!started["stand-fix-15-1"]);
  assert.equal(records.get(`stands/run15/${id}-m15`).down, "exit 3");
  assert.ok(!steps.has("stand-up-15-1-again"));
});

test("a repair can remove the runner itself: tests that are gone leave the stand not checked", async () => {
  at = run(16, { e2e: { write: "a test", run: { mode: "named", names: ["export"] } } }, { "stack-up": "true", "stack-e2e": "false", "stack-down": "true" });
  play.loops = { "e2e-write-16": () => true, "e2e-fix-16-1": () => (scripts({ "stack-up": "true", "stack-down": "true" }), true) };
  end = await check(at);
  assert.match(end.blocked, /no stack-e2e/);
  assert.equal(end.failed, false);
});

// A check can go on after the stack step is in the journal.
for (const [n, stage] of [[31, "stand-build"], [32, "stand-up"], [33, "e2e"], [34, "qa-end"]]) {
  test(`a commit made after the stand was configured stops the check before ${stage}`, async () => {
    at = run(n, { qa: scenarios, e2e: { write: "", run: { mode: "all" } } },
      { "stack-up": "true", "stack-build": "true", "stack-e2e": "true", "stack-down": "true" });
    play.beforeStep = (name) => {
      if (name === `${stage}-${n}-1`) commit("moved", "changed since stand configuration");
    };
    await assert.rejects(check(at), /Expected a clean milestone/);
    play.beforeStep = undefined;
    assert.ok(!steps.has(`shots-${n}-1`));
    const { stopStands } = await import("../../workflows/src/program/stack.mjs");
    await stopStands(at.c.run.id).run();
  });
}

test("a checkout that moved cannot stand in for the reviewed build", async () => {
  at = run(13, { qa: scenarios }, { "stack-up": "true", "stack-down": "true" });
  commit("after", "unreviewed");
  await assert.rejects(check(at), /Expected a clean milestone/);
  assert.ok(!steps.has("stand-up-13-1"));
});

test("the line a loop is given runs a command as the stand does, without the variables of its own shell", () => {
  process.env.ONLY_HERE = "1";
  const stand = { env: { PATH: process.env.PATH, EPIC_ID: "it's" } };
  assert.equal(execFileSync("sh", ["-c", `${bare(stand)} 'echo "$EPIC_ID" "\${ONLY_HERE-none}" "$@"' sh 'a b'`], { encoding: "utf8" }), "it's none a b\n");
});

// Only the new epic changes branches under the test writer.
for (const [n, epic] of [[21, true], [22, false]]) {
  test(`QA sends a build back, ${epic ? "to a new epic" : "on its own branch"}, and the repair of the tests starts from what was built again`, async () => {
    at = run(n, { task: "Export orders", qa: scenarios, e2e: { write: "Check CSV", run: { mode: "named", names: ["export"] } } }, {
      "stack-up": "true", "stack-down": "true",
      "stack-e2e": "test ! -e rebuilt || test -e repaired || { echo 'columns differ'; exit 1; } #",
    });
    at.c.prompts["e2e-red"] = readFileSync(new URL("../../workflows/prompts/program/e2e-red.md", import.meta.url), "utf8");
    if (epic) {
      at.stored.branch = "epic/A";
      git("switch", "-qc", at.stored.branch);
    }
    play.qa = states("fail");
    const writer = `e2e-write-${n}`;
    const fix = `e2e-fix-${n}-2`;
    const branch = epic ? "epic/B" : at.stored.branch;
    let base;
    play.loops = {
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
      play.qa = states("pass");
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
  });
}

for (const [n, stepName] of [[8, "stand-up-8-1"], [9, "e2e-9-1"]]) {
  test(`a check that ran out of time at ${stepName} gives no verdict on the work and starts no repair loop`, async () => {
    play.cut = stepName;
    at = run(n, { e2e: { write: "a test", run: { mode: "named", names: ["a"] } } }, { "stack-up": "true", "stack-down": "true", "stack-e2e": "true" });
    play.loops = { [`e2e-write-${n}`]: () => true };
    end = await check(at);
    assert.equal(end.failed, false);
    assert.ok(end.blocked);
    assert.match(at.c.shows.at(-1), /time limit/);
    assert.deepEqual(Object.keys(started), Object.keys(play.loops));
  });
}
