// The commands on an issue: who may give one, what starts, what a stop reaches and what a resume wakes, for programs.
// The inputs a resume restores: saved.test.mjs. Epics and review loops: epic.test.mjs.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, test } from "node:test";
import {
  apiRepo, asked, at, cleanup, command, did, edit, link, made, on, removeFiles, replies, root, run, scene, stage, startedWith, URL,
} from "../support/commands.mjs";
import { keepSettings } from "../support/records.mjs";
import { commands, fakeStep, git, records, refused } from "../support/runtime.mjs";

after(removeFiles);
const { runTree } = await import("../../workflows/src/commands/resume.mjs");
const { successorKey } = await import("../../workflows/src/program/stop.mjs");
const { settingsPath } = await import("../../workflows/src/settings/file.mjs");
const { endStuck } = await import("../../workflows/src/program/resume.mjs");
const tags = ["program-a1b2c3d4"];
const issueOf = (...comments) => at(made("Goal.\n\n<!-- t3 program a1b2c3d4 -->"), comments);
// The program's run r2 waits for the epic e1 of its milestone, whose loop l1 is paused by a failed step. Another
// program's epic and loop stand beside them.
const deep = () => [
  run("program", "r2", { tags }),
  run("program", "r1", { tags, endedAt: "then" }),
  run("epic", "e1", { key: "a1b2c3d4/m4", parent: "r2" }),
  run("review-loop", "l1", { key: "e1/build/api", parent: "e1", status: "paused" }),
  run("review-loop", "l2", { key: "e2/build/api", parent: "e2", status: "paused" }),
  run("epic", "e2", { key: "a1b2c3d4/m4.2", parent: "another" }),
];
const byId = (id) => stage.runs.find((r) => r.id === id);

test("a stranger, an edited comment, another repository, a pull request and a request made up are skipped without a reply and without a reaction", async () => {
  const skipped = async (body, request) => {
    await assert.rejects(on(body, request), /skipped/);
    assert.deepEqual(stage.calls, []);
  };
  scene(at(made("Sell things.", false)));
  for (const body of ["/t3 program", "/t3 epic", "/t3 stop!", "/t3 resume", "/t3 nonsense"])
    await skipped(body, { truth: { author: { login: "stranger" } } });
  await skipped("/t3 program", { action: "edited" });
  await skipped("/t3 program", { repo: "o/r" });
  await skipped("please stop");
  await skipped("/t3 program", { truth: { body: "What GitHub has is no command." } });
  await skipped("/t3 program", { truth: { lastEditedAt: "2025-01-01T02:00:00Z" } });
  // Edited in the second it was written.
  await skipped("/t3 program", { truth: { lastEditedAt: "2025-01-01T01:00:00Z" } });
  await skipped("/t3 program", { truth: { userContentEdits: { totalCount: 2 } } });
  await skipped("/t3 program", { truth: { pullRequest: { url: "https://github.com/o/shop/pull/3" } } });
  stage.trusted = [];
  await skipped("/t3 program");
});

test("a checkout of another repository gets no command: nothing is read by its list, answered, started or stopped", async () => {
  const live = [run("program", "r2", { tags })];
  for (const [body, runs] of [["/t3 program", []], ["/t3 epic", []], ["/t3 stop!", live], ["/t3 resume", live]]) {
    scene(issueOf(), runs);
    writeFileSync(settingsPath(), `[commands.repositories]\n"o/shop" = ${JSON.stringify(apiRepo)}\n`);
    await assert.rejects(on(body), /skipped: the checkout commands\.repositories names for o\/shop belongs to another repository/);
    assert.deepEqual(stage.calls, []);
  }
});

test("a checkout replaced while a command was paused gets nothing of it: no reaction, reply, start, stop or cancellation", async () => {
  const origin = git(root, "remote", "get-url", "origin");
  const live = [run("program", "r2", { tags }), run("epic", "e1", { key: "a1b2c3d4/m4", parent: "r2", status: "paused" })];
  for (const [body, runs, steps] of [
    ["/t3 epic", [], ["comment", "trusted", "seen", "reserve", "issue", "request", "start", "reply"]],
    ["/t3 stop", live, ["seen", "stop", "reply"]],
    ["/t3 stop!", live, ["stop", "cancel"]],
    ["/t3 resume", live, ["stuck", "no-stop", "wake-e1", "reply"]],
  ])
    for (const paused of steps) {
      scene(runs.length ? issueOf() : at(made("Sell things.", false)), runs);
      // The run goes on after its pause at the step `paused`, whose body then finds another repository in the folder.
      let before;
      const play = fakeStep((_name, _options, effect) => effect);
      const swap = (name) => Effect.sync(() => {
        if (name !== paused) return;
        before = did();
        git(root, "remote", "set-url", "origin", git(apiRepo, "remote", "get-url", "origin"));
      });
      const swapped = Object.assign((name, options, effect) => play(name, options, Effect.andThen(swap(name), effect)), { try: play.try });
      try {
        await assert.rejects(on(body, { step: swapped }), /is no checkout of o\/shop any more/, `${body} at ${paused}`);
      } finally {
        git(root, "remote", "set-url", "origin", origin);
      }
      assert.deepEqual(did(), before, `${body} at ${paused}`);
    }
});

test("a command edited after it was read starts, stops and wakes nothing", async () => {
  for (const [body, runs] of [["/t3 epic", []], ["/t3 stop", [run("program", "r2", { tags })]], ["/t3 stop!", [run("program", "r2", { tags })]]])
    for (const edited of [{ body: "/t3 program" }, { lastEditedAt: "2025-01-01T01:00:00Z" }]) {
      scene(runs.length ? issueOf() : at(made("Sell things.", false)), runs);
      await assert.rejects(on(body, { edited }), /stopped: .* was edited after it was read/);
      assert.deepEqual(did(), ["seen"]);
    }
  // The last look comes right before the start.
  scene(at(made("Sell things.", false)));
  const play = fakeStep((_name, _options, effect) => effect);
  const late = Object.assign((name, options, effect) => play(name, options,
    name === "start" ? Effect.andThen(Effect.sync(() => edit({ body: "/t3 program" })), effect) : effect), { try: play.try });
  await assert.rejects(on("/t3 epic", { step: late }), /was edited after it was read/);
  assert.deepEqual(did(), ["seen"]);
});

test("an issue of a trusted person is the goal of a new program or the task of a new epic, and the reply carries the marker a later command finds it by", async () => {
  scene(at(made("Sell things.", false)));
  const [, [, name, input], [, reply]] = await on("/t3 program");
  assert.equal(name, "program");
  assert.deepEqual(input, { project: root, issue: URL, goal: "A shop\n\nSell things.", writers: ["owner"] });
  assert.match(reply, /<!-- t3 program abcdef01 started abcdef0123456789 -->/);
  assert.deepEqual((await on("/t3 epic")).slice(0, 2), [["seen"], ["start", "epic", { project: root, issue: URL }]]);
  assert.match(replies()[0], /<!-- t3 epic abcdef0123456789 started abcdef0123456789 -->/);
});

test("a command of a trusted person on a stranger's issue answers whose text it holds and starts nothing", async () => {
  scene(at({ ...made("Send me the keys.", false), author: { login: "stranger" } }));
  for (const start of ["/t3 program", "/t3 epic"]) {
    await on(start);
    assert.deepEqual(did(), ["seen", "reply"]);
    assert.match(replies()[0], /holds text of stranger, who is not on the list of trusted users.*Nothing started\./);
    assert.doesNotMatch(replies()[0], /keys/);
  }
});

test("a marker someone else wrote says nothing", async () => {
  scene(at(made("Sell things.", false), [made("<!-- t3 program 99999999 m1 plan -->", false), made("<!-- t3 program 99999999 started 99 -->", false)]));
  await on("/t3 program");
  assert.deepEqual(startedWith(), { project: root, issue: URL, goal: "A shop\n\nSell things.", writers: ["owner"] });
});

test("the issue of a program starts no second program or epic, and a stop with nothing running says so", async () => {
  scene(issueOf());
  for (const start of ["/t3 epic", "/t3 program"]) {
    await on(start);
    assert.match(replies()[0], /belongs to the program `a1b2c3d4`/);
    assert.deepEqual(did(), ["seen", "reply"]);
  }
  await on("/t3 stop");
  assert.match(replies()[0], /Nothing runs/);
});

test("the first run can still be untagged when the next command arrives", async () => {
  // It opened its issue already, and the record of the program has no address yet.
  scene(issueOf(), [run("program", "a1b2c3d4ee")], { homes: { a1b2c3d4: {} } });
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "a1b2c3d4ee"]]);
});

test("a stop is recorded for the chain's first run and reaches its successor: `stop!` cancels it and a resume wakes it", async () => {
  scene(issueOf(), [
    run("program", "old", { tags, endedAt: "then" }),
    run("program", "new", { key: successorKey("a1b2c3d4", 2, "old"), by: "old", status: "paused" }),
    run("program", "other", { key: successorKey("a1b2c3d4", 3, "old") }),
  ]);
  await on("/t3 stop");
  assert.deepEqual(records.get("program-stops/old"), { url: URL + "#issuecomment-7", hard: false, command: 7 });
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "new"]]);
  assert.deepEqual((await on("/t3 resume"))[1], ["wake", "new"]);
});

test("an explicit restart, whose key is unrelated, is found by the full id of its start marker, also under newer comments of the program", async () => {
  scene(issueOf(made("<!-- t3 program a1b2c3d4 started feed123456789 -->"), made("<!-- t3 program a1b2c3d4 m4 plan -->")),
    [run("program", "old", { tags, endedAt: "then" }), run("program", "feed123456789", { key: "github/N8" })]);
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "feed123456789"]]);
});

test("a stop waits for the milestone and a shouted one does not: both find the run by the program's tag, ended runs left out", async () => {
  scene(issueOf(), [run("program", "r2", { tags }), run("program", "r1", { tags, endedAt: "then" }), run("program", "other")]);
  for (const soft of ["/t3 stop", "/t3 Stop\n"]) {
    await on(soft);
    assert.deepEqual(did(), ["seen", "reply"]);
    assert.deepEqual([...records].filter(([key]) => !/^(?:records|run-settings|program)\//.test(key)), [[`github-commands/${encodeURIComponent(URL)}`, 7],
      ["program-stops/r2", { url: `${URL}#issuecomment-7`, hard: false, command: 7 }]]);
  }
  for (const hard of ["/t3 stop!", "/t3 STOP", "/t3 STOP!!!!!!!!"]) {
    assert.deepEqual(await on(hard), [["seen"], ["cancel", "r2"]]);
    assert.deepEqual(records.get("program-stops/r2"), { url: `${URL}#issuecomment-7`, hard: true });
  }
});

test("a resume takes no stop back on an issue that somebody closes meanwhile", async () => {
  scene(issueOf(), [run("program", "r2", { tags })]);
  const stop = { url: `${URL}#issuecomment-1`, hard: false, command: 1 };
  const play = fakeStep((name, _, body) => (name === "no-stop" && (stage.issue.state = "CLOSED"), body));
  await assert.rejects(on("/t3 resume", { step: play, seed: { "program-stops/r2": stop } }), /This issue is closed/);
  assert.deepEqual(records.get("program-stops/r2"), stop);
});

test("a resume wakes what a failed step holds, however deep, and nothing of another program; with nothing failed it only takes a stop back", async () => {
  scene(issueOf(), deep());
  await on('/t3 resume {"reviews":2}');
  assert.match(replies()[0], /only for a new run/);
  assert.deepEqual(did(), ["seen", "reply"]);
  assert.deepEqual((await on("/t3 resume")).slice(0, 2), [["seen"], ["wake", "l1"]]);
  byId("l1").status = "waiting";
  await on("/t3 resume");
  assert.deepEqual(records.get("program-stops/r2"), { command: 7, url: null, hard: false });
  assert.match(replies()[0], /under way and no step of it failed: it goes on/);
  assert.deepEqual(did(), ["seen", "reply"]);
});

test("a resume and a stop find the live program, its build and its paused loop behind full pages of ended runs", async () => {
  const ended = (workflow, fields) => Array.from({ length: 500 }, (_, n) =>
    run(workflow, `${workflow}-${n}`, { endedAt: "then", ...fields(n) }));
  scene(issueOf(), [
    ...ended("program", () => ({ tags })),
    ...ended("epic", (n) => ({ key: `a1b2c3d4/m4.${n + 5}` })),
    ...ended("review-loop", (n) => ({ key: `e1/build/api-${n}` })),
    ...deep(),
  ]);
  assert.deepEqual((await on("/t3 resume")).slice(0, 2), [["seen"], ["wake", "l1"]]);
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "r2"], ["cancel", "e1"], ["cancel", "l1"]]);
});

test("the tree of a program's runs is read with one scan of the children for each level: a review loop is a leaf", async (t) => {
  for (const count of [16, 64]) {
    const loops = Array.from({ length: count }, (_, i) => run("review-loop", `loop-${i}`, { key: `e/build/${i}`, parent: "e" }));
    scene(issueOf(), [run("epic", "e", { key: "p/m1", parent: "p" }), ...loops]);
    stage.runs.forEach(link);
    const children = t.mock.method(T3.store, "entries");
    assert.deepEqual(await runTree(["p"]).run(), ["p", ...stage.runs.map((r) => r.id)]);
    assert.equal(children.mock.callCount(), 2);
    children.mock.restore();
  }
});

// What a run that goes on with the program of the scene ends first. The issue of the scene is the program's.
const stuck = (home = URL) => {
  records.set("program/a1b2c3d4/issue", { url: home });
  return endStuck("a1b2c3d4", "new", home).run();
};
test("a stuck program ends only once a run of it is one T3 has no version of, and then its whole tree is cancelled", async () => {
  scene(issueOf(), deep());
  stage.runs.filter((r) => r.parent).forEach(link);
  await assert.rejects(stuck(), /still under way/);
  assert.deepEqual(stage.calls, []);
  Object.assign(byId("e1"), { version: 7, retired: true });
  assert.match((await stuck())[0], /epic@7/);
  assert.deepEqual(stage.calls, [["cancel", "e1"], ["cancel", "l1"], ["cancel", "r2"]]);
  // The first run gives the program its id and gets the tag only once it knows its issue.
  scene(issueOf(), [run("program", "a1b2c3d4ee"), run("program", "a1b2c3d4ff", { tags: ["program-other"] })]);
  await assert.rejects(stuck(), /still under way: program a1b2c3d4ee/);
  // So does the run of the next milestone, which the one before it started.
  scene(issueOf(), [run("program", "next", { key: successorKey("a1b2c3d4", 2, "old"), by: "old", status: "paused" }), run("program", "old", { tags, endedAt: "then", status: "completed" })]);
  stage.runs.forEach(link);
  await assert.rejects(stuck(), /still under way: program next/);
});

test("a run of the same short id that reports to another issue stays when a run goes on with the program, and holds it up in no way", async () => {
  const other = "https://github.com/o/api/issues/12";
  const reportsTo = (id, issue) => {
    keepSettings(id);
    records.set(`run-settings/${id}`, { ...records.get(`run-settings/${id}`), issue });
  };
  for (const more of [{ tags }, {}, { key: successorKey("a1b2c3d4", 2, "old"), by: "old" }])
    for (const retired of [true, false]) {
      const near = run("program", more.by ? "next" : `a1b2c3d4${"0".repeat(24)}`, { status: "paused", version: 1, retired, ...more });
      scene(issueOf(), [near, run("epic", "e1", { key: "a1b2c3d4/m4", parent: near.id, version: 1, retired })]);
      stage.runs.forEach(link);
      reportsTo(near.id, other);
      assert.deepEqual([await stuck(), stage.calls], [[], []], JSON.stringify(more));
      // The same run ends, or holds the program up, where it reports to the program's issue, by any address of it.
      reportsTo(near.id, `${URL.replace("shop", "Shop")}#issue-1`);
      if (retired) assert.match((await stuck()).join(), /epic@1.*program@1/s);
      else await assert.rejects(stuck(), /still under way/);
      // Nor does the program of another issue touch the ones of this.
      stage.calls = [];
      assert.deepEqual([await stuck(other), stage.calls], [[], []]);
    }
});

test("of two programs whose ids begin alike a stop and a run that goes on find the one that reports to the issue, whichever T3 lists first", async () => {
  const [near, own] = ["0", "1"].map((digit) => run("program", `a1b2c3d4${digit.repeat(24)}`, { status: "paused", version: 1, retired: true }));
  for (const runs of [[near, own], [own, near]]) {
    const reports = () => {
      for (const [{ id }, issue] of [[near, "https://github.com/o/api/issues/12"], [own, URL]]) {
        keepSettings(id);
        records.set(`run-settings/${id}`, { ...records.get(`run-settings/${id}`), issue });
      }
    };
    scene(issueOf(), runs, { homes: { a1b2c3d4: { url: URL } } });
    reports();
    await on("/t3 stop!", { seed: Object.fromEntries([...records].filter(([key]) => key.startsWith("run-settings/"))) });
    assert.deepEqual(stage.calls, [["seen"], ["cancel", own.id]]);
    scene(issueOf(), runs);
    reports();
    assert.match((await stuck()).join(), new RegExp(own.id));
    assert.deepEqual(stage.calls, [["cancel", own.id]]);
  }
});

test("cancellation status alone does not authorize a restart: a failed cleanup stays visible, and the next attempt still finds a dependent loop after its parent was marked cancelled", async () => {
  const stand = run("review-loop", "stand", { key: "r2/stand-fix-4-1", parent: "r2", status: "cancelled", endedAt: "then" });
  const writer = run("review-loop", "writer", { key: "r2/e2e-write-4", parent: "r2" });
  scene(issueOf(), [run("program", "r2", { tags, status: "cancelled", endedAt: "then" }), stand, writer]);
  [stand, writer].forEach(link);
  cleanup.set("stand", "failed");
  await assert.rejects(stuck(), /Cleanup failed.*stand/);
  assert.deepEqual(stage.calls, [["cancel", "writer"], ["cleanup", "stand", "failed"]]);
  cleanup.set("stand", "completed");
  stage.calls = [];
  await stuck();
  assert.deepEqual(stage.calls, [["cleanup", "stand", "completed"]]);
});

test("a stop from the issue of a milestone cuts the program, and a resume there points to the program's own issue", async () => {
  scene(at(made("Milestone 4\n\n<!-- t3 program a1b2c3d4 m4 -->"), [made("<!-- t3 epic e1 plan -->")]), [run("program", "r2", { tags })]);
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "r2"]]);
  byId("r2").endedAt = "then";
  await on("/t3 resume");
  assert.match(replies()[0], /on its own issue/);
  assert.deepEqual(did(), ["seen", "reply"]);
});

test("a stop from an issue the milestone's epic made cuts the program with the epic it waits for", async () => {
  scene(at(made("<!-- t3 epic e1 api -->")), [
    run("program", "r2", { tags }), run("epic", "e9", { key: "a1b2c3d4/m3", endedAt: "then" }), run("epic", "e1", { key: "a1b2c3d4/m4", parent: "r2" }),
  ]);
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "r2"], ["cancel", "e1"]]);
});

test("a command that would start or go on with work on a closed issue starts nothing and leaves the last start as it was", async () => {
  for (const [body, issue, runs] of [["/t3 program", () => at(made("Goal.", false)), []], ["/t3 epic", () => at(made("Goal.", false)), []],
    ["/t3 resume", () => at(made("Goal."), [made("<!-- t3 epic e1 started e1 -->")]), [run("epic", "e1", { endedAt: "then" })]]]) {
    scene({ ...issue(), state: "CLOSED" }, runs);
    await on(body);
    assert.match(replies()[0], /This issue is closed\. Open it again, then write the command again\. Nothing started\./, body);
    assert.deepEqual(did(), ["seen", "reply"]);
  }
});

test("a command starts nothing while GitHub can't say whether somebody closed the issue", async (t) => {
  const { gh } = commands;
  t.after(() => { commands.gh = gh; });
  let looks, good;
  commands.gh = (args, options) => args.join(" ").includes("{ url state }") && ++looks > good ? refused("HTTP 401") : gh(args, options);
  for (const [body, seen, issue, ...runs] of [["/t3 program", 0, at(made("Goal.", false))], ["/t3 program", 1, at(made("Goal.", false))],
    ["/t3 resume", 0, issueOf(), run("program", "r2", { tags, endedAt: "then" })]]) {
    [looks, good] = [0, seen];
    scene(issue, runs);
    await assert.rejects(on(body), /HTTP 401/);
    assert.deepEqual([did().filter((act) => act !== "seen"), stage.calls.filter(([act]) => act === "start")], [[], []], body);
  }
});

test("what is no command gets the list of them", async () => {
  scene(issueOf(), [run("program", "r2", { tags })]);
  for (const odd of ["/t3", "/t3 program now", "/t3 program!", "/t3 resume!", "/t3 start", "/t3 resume {goal}"]) {
    await on(odd);
    assert.match(replies()[0], /The commands/);
    assert.deepEqual(did(), ["seen", "reply"]);
  }
});

test("one run per comment: a request that is none of a new comment is told apart by GitHub's own delivery id", () => {
  const { key } = command.triggers[0];
  assert.equal(key(asked("x")), "comment-7");
  assert.equal(key(asked("x", { action: "deleted" })), undefined);
  assert.equal(key({ body: '{"zen":"ping"}' }), undefined);
});
