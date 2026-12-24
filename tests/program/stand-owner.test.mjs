// What of a stand goes to the owner, and what is merged or dropped without a question (lib/test-stand.mjs).
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { records } from "../support/runtime.mjs";
import { ISSUE, brief, check, cleanup, closed, commit, git, id, play, root, run, scenarios, started, states, steps, tmp } from "../support/stand.mjs";

after(cleanup);
const { checkOf } = await import("../../workflows/src/program/stand.mjs");
const { settle } = await import("../../workflows/src/program/merge.mjs");
const programHead = git("rev-parse", "program/p");
let at, end;

test("a stopped writer keeps its commit for the owner's decision, and is no failure of the stand", async () => {
  play.loops = { "e2e-write-10": () => (commit("unfinished", "work"), false) };
  at = run(10, { e2e: { write: "a test", run: { mode: "none" } } }, {});
  end = await check(at);
  assert.equal(end.stored.disposition, "stopped");
  assert.equal(end.stored.repos[0].head, git("rev-parse", "HEAD"));
  assert.equal(end.failed, false);
  assert.deepEqual(end.deferred, { e2e: { write: "a test", run: { mode: "none" } } });
  const stopped = await settle({
    ...at.c, where: "", stored: end.stored,
    passed: false, fell: false, blocked: null, round: 0, shown: end.shown, outcome: "stopped",
    publish: () => Effect.succeed(""), status: () => Effect.void,
    asking: (_, spec) => Effect.sync(() => {
      assert.deepEqual(spec.choices.map((x) => x.value), ["merge", "drop", "stop"]);
      return { value: { choice: "drop", reason: "" } };
    }),
  }).run();
  assert.equal(stopped.choice, "drop"); // only the owner's answer drops
  assert.equal(git("rev-parse", "program/p"), programHead);
});

for (const [n, failed] of [[35, "e2e-write-35"], [36, "e2e-fix-36-1"], [37, "stand-fix-37-1"]]) {
  test(`a dirty milestone is never offered for merge once ${failed} stopped`, async () => {
    at = run(n, { e2e: { write: "write tests", run: { mode: "all" } } },
      { "stack-up": n === 37 ? "false" : "true", "stack-down": "true", "stack-e2e": "false" });
    play.loops = { [`e2e-write-${n}`]: () => true, [failed]: () => (writeFileSync(join(root, "pending"), "work"), false) };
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
  });
}

for (const [n, script, scenario] of [
  [23, "stack-build", "retry"],
  [24, "stack-up", "changed"],
  [25, "stack-e2e", "retry"],
  [26, "stack-up", "preview"],
  [27, "stack-up", "replay"],
]) {
  test(`a prerequisite the code cannot supply goes to the owner at the first failure of ${script} (milestone ${n}: ${scenario})`, async () => {
    const preview = scenario === "preview";
    const ready = join(tmp, `ready-${n}`);
    const needs = "Grant test access at https://example.org/settings";
    const head = git("rev-parse", "program/p");
    at = run(n, preview ? {} : { e2e: { write: "export", run: { mode: "all" } } }, {
      "stack-build": "exit 1", "stack-up": "echo private-login", "stack-down": "true", "stack-e2e": "true",
      [script]: `test -e '${ready}' || { echo '${needs}' >&2; exit 75; }`,
    });
    at.c.input.autoMerge = !preview && scenario !== "changed";
    play.loops = { [`e2e-write-${n}`]: () => true };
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
      return;
    }
    if (scenario === "replay") {
      // On replay the stack step may already be in the journal when stack-up resumes.
      play.beforeStep = (name) => {
        if (name === `stand-up-${n}-2`) commit("moved", "changed since stand configuration");
      };
      await assert.rejects(retry(), /Expected a clean milestone/);
      play.beforeStep = undefined;
      assert.ok(!records.has(`stands/run${n}/${id}-m${n}`));
      return;
    }
    if (preview) {
      end = await retry();
      await ask(1, null);
      return;
    }
    writeFileSync(ready, "");
    end = await retry();
    assert.deepEqual([end.failed, end.blocked, end.next.reworks], [false, null, 0]);
    assert.equal(end.stored.repos[0].head, at.stored.repos[0].head);
    assert.deepEqual(Object.keys(started), Object.keys(play.loops));
    assert.equal((await settle({ ...at.c, ...end, passed: true, fell: false, round: 1, outcome: "passed" }).run()).choice, "merge");
    assert.equal(git("rev-parse", "program/p"), at.stored.repos[0].head);
  });
}

test("after `again` the owner's commits on the stand need a decision on their exact diff, and a commit after it stops the merge", async () => {
  at = run(14, { qa: scenarios }, { "stack-up": "true", "stack-down": "true" });
  play.qa = states("pass");
  const before = at.stored.repos[0].head;
  const repair = commit("manual", "owner repair");
  end = await checkOf(at.c, { runId: "b" }, at.stored, null, { k: 1, writer: null, reworks: 0 }).run();
  assert.deepEqual([end.failed, end.blocked], [false, null]);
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
});

for (const [n, choice] of [[19, "drop"], [20, "merge"]]) {
  test(`${choice === "drop" ? "the owner's drop" : "an automatic merge"} cannot hand off a stand that does not stop`, async () => {
    const calls = join(tmp, `calls-${n}`);
    const before = git("rev-parse", "program/p");
    at = run(n, { qa: scenarios }, { "stack-up": `echo up >> '${calls}'`, "stack-down": `echo down >> '${calls}'; exit 3` });
    play.qa = states("pass");
    end = await check(at);
    const attempt = settle({
      ...at.c, stored: end.stored, passed: choice === "merge", fell: false, blocked: null, round: 0, shown: end.shown,
      publish: () => Effect.succeed(""), status: () => Effect.void, asking: () => Effect.succeed({ value: { choice } }),
    });
    await assert.rejects(attempt.run(), /did not stop: .* exited 3/);
    assert.equal(readFileSync(calls, "utf8"), "up\ndown\ndown\n");
    assert.equal(git("branch", "--show-current"), end.stored.branch);
    assert.equal(git("rev-parse", "program/p"), before);
    assert.ok(!(at.c.ticket in closed));
    assert.ok(records.has(`stands/run${n}/${id}-m${n}`));
  });
}

const asked = [];
const settled = async (n, checks, plan = { qa: scenarios }) => {
  at = run(n, plan, { "stack-up": "true", "stack-e2e": "true", "stack-down": n === 4 ? `test -e '${tmp}/retry' || { touch '${tmp}/retry'; exit 3; }` : "true" });
  if (n === 5) {
    const api = join(tmp, "o", "api");
    git("clone", "-q", "-b", "program/p", root, api);
    at.c.setup.places.api = at.c.setup.repos.api = api;
  }
  play.qa = checks;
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

test("the first milestone that falls on its stand is merged unasked, with what its stand showed in the report", async () => {
  closed[`${ISSUE}/m3`] = "not planned"; // the milestone before the first: dropped, so it did not fall
  const merged = await settled(4, states("fail"));
  assert.equal(merged.choice, "merge");
  assert.deepEqual(asked, []);
  assert.equal(git("rev-parse", "program/p"), git("rev-parse", `milestone/${id}-m4`));
  assert.equal(closed[`${ISSUE}/m4`], "completed");
  assert.match(at.c.heads.at(-1), /Cleanup succeeded on retry/);
  assert.ok(!records.has(`stands/run4/${id}-m4`));
  assert.deepEqual(end.deferred, { qa: scenarios });
  assert.match(merged.report, /^Milestone 4, "t": its outcome\. It is merged[^]*left out[^]*a part[^]*What its stand showed:[^]*falls short[^]*did not stop/);
});

test("the next one that falls goes to the owner, whose drop closes it as not planned", async () => {
  const dropped = await settled(5, []);
  assert.equal(dropped.choice, "drop");
  assert.match(dropped.report, /The owner dropped it[^]*The owner said: not worth it/);
  assert.doesNotMatch(dropped.report, /a part/);
  assert.equal(asked[0][0], "owner-merge-5");
  assert.match(asked[0][1], /could not be checked: QA gave no result[^]*The stand of milestone 4/);
  assert.deepEqual([closed[`${ISSUE}/m5`], git("rev-parse", "program/p")], ["not planned", git("rev-parse", `milestone/${id}-m4`)]);
});

test("one that holds in between is merged, and the count begins anew", async () => {
  assert.equal((await settled(6, states("pass"))).choice, "merge");
  const mixed = await settled(7, [...states("pass"), { ...states("blocked")[0], id: "csv" }],
    { qa: [...scenarios, { id: "csv", action: "Download CSV" }], e2e: { write: "", run: { mode: "all" } } });
  assert.equal(mixed.choice, "merge");
  assert.deepEqual(end.deferred, { qa: [{ id: "csv", action: "Download CSV" }] });
  assert.equal(asked.length, 1);
});
