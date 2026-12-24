// The commands of the owner on an issue (github-comment.mjs), whole, on the stage of lib/test-commands.mjs:
// `node lib/commands.test.mjs`.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { commands, fakeStep, records } from "../support/runtime.mjs";
import { URL, asked, at, cancelled, cleanup, command, link, made, model, on, remember, removeFiles, replies, root, run, save, stage } from "../support/commands.mjs";

after(removeFiles);
const { successorKey } = await import("../../workflows/src/program/stop.mjs");
const { default: program } = await import("../../workflows/program.mjs");
const { endStuck } = await import("../../workflows/src/program/resume.mjs");
const huge = "я".repeat(24_000);
const owner = { goal: "private/PRD.md", base: "stable", autoMerge: false, milestones: 8,
  epic: { approvePlan: true, ciCycles: 6, reviews: 4, planReviewers: [], seamReviewer: null, scout: model }, qa: model };
const patch = '/t3 resume {"autoMerge":true,"epic":{"reviews":2}}';
const deep = [
  run("epic", "e1", { key: "a1b2c3d4/m4", parent: "r2" }),
  run("review-loop", "l1", { key: "e1/build/api", parent: "e1", status: "paused" }),
  run("review-loop", "l2", { key: "e2/build/api", parent: "e2", status: "paused" }),
  run("epic", "e2", { key: "a1b2c3d4/m4.2", parent: "another" }),
];
const changed = { goal: "changed", autoMerge: true, epic: { approvePlan: false } };
let saved, top, attempt, recent;

test("nothing starts for anyone else, on an edit, in another repository, on a pull request, or on a request made up", async () => {
  stage.issue = at(made("Sell things.", false));
  stage.runs = [];
  await assert.rejects(on("/t3 program", { login: "stranger" }), /skipped/);
  await assert.rejects(on("/t3 program", { action: "edited" }), /skipped/);
  await assert.rejects(on("/t3 program", { repo: "o/r" }), /skipped/);
  await assert.rejects(on("please stop"), /skipped/);
  await assert.rejects(on("/t3 stop!", { truth: { user: { login: "stranger" } } }), /skipped/);
  await assert.rejects(on("/t3 program", { truth: { html_url: "https://github.com/o/shop/pull/3#issuecomment-7" } }), /skipped/);
  assert.deepEqual(stage.calls, []);
});

test("an input too large by its UTF-8 bytes, its JSON escaping or the overhead of age is refused, and the refusal carries none of it", async () => {
  stage.issue = at(made(huge, false));
  for (const [name, advice] of [["program", /PRD.md/], ["epic", /shorter `task`.*link/]]) {
    await on(`/t3 ${name}`);
    assert.deepEqual(stage.calls.map(([what]) => what), ["seen", "reply"]);
    assert.match(replies()[0], advice);
    assert.doesNotMatch(replies()[0], /я/);
  }
  const seal = (task) => remember("epic", "e1", "e1", URL, { root, task }).run();
  stage.calls = [];
  try {
    commands.sealed = 0;
    await assert.rejects(seal(huge), /stopped: .*shorter/);
    await assert.rejects(seal('"'.repeat(24_000)), /stopped: .*shorter/);
    await assert.rejects(seal("private"), /age failed.*FNOX/);
    commands.sealed = 45_000;
    await assert.rejects(seal("private"), /stopped: .*shorter/);
    assert.equal(replies().length, 3);
    assert.doesNotMatch(replies().join(""), /private|я|<!-- input /);
    commands.sealed = 44_900;
    await seal("private");
    assert.match(replies().at(-1), /<!-- input .* -->\n\n<!-- t3 epic e1 input e1 -->$/);
  } finally {
    commands.sealed = undefined;
  }
});

test("an issue of the owner is the goal of a new program, and the reply carries the marker a later command finds it by", async () => {
  stage.issue = at(made("Sell things.", false));
  const [, [, name, input], [, reply]] = await on("/t3 program");
  assert.equal(name, "program");
  assert.deepEqual({ ...input, root: "" }, { root: "", issue: URL, goal: "A shop\n\nSell things." });
  assert.match(reply, /<!-- t3 program abcdef01 started abcdef0123456789 -->/);
  assert.equal((await on("/t3 epic"))[1][2].goal, undefined);
});

test("a marker someone else wrote says nothing", async () => {
  stage.issue = at(made("Sell things.", false), [made("<!-- t3 program 99999999 m1 plan -->", false)]);
  assert.equal((await on("/t3 program"))[1][2].program, undefined);
});

test("a program saves its settings on the issue once, with nothing private, and a chained milestone does not replace them", async () => {
  // Stop after the program has read the supplied issue. A chained milestone must not
  // replace the initial budget with its remaining allowance.
  stage.issue = at(made("Different public goal.\n\n<!-- t3 program a1b2c3d4 -->"));
  T3.step = fakeStep((name, _, body) => name === "prompts" ? Effect.fail(new Error("cut"))
    : name === "resume" ? Effect.succeed({ outcome: "done", value: { milestone: 7, attempt: 1, report: null, again: null, repos: {}, roadmap: "ROADMAP.md", heads: {} } }) : body);
  const start = async (more) => {
    stage.calls = [];
    await assert.rejects(program.body({ root, issue: URL, ...owner, thread: "gone", token: "private",
      epic: { ...owner.epic, worktrees: { api: "gone" }, watcher: "gone" }, ...more }, { id: "a1b2c3d4ee" }).run(), /cut/);
    return replies();
  };
  const [body] = await start({});
  assert.doesNotMatch(body, /private|token|thread|worktrees|autoMerge/);
  saved = made(body);
  assert.deepEqual(await start({ program: "a1b2c3d4", milestone: 7, milestones: 2, report: "old", before: {} }), []);
});

test("only settings the run itself saved, unedited, are restored: a resume goes on with them, and one with a goal too large is refused (the program above)", async () => {
  stage.issue.comments.nodes = [made(saved.body, false)];
  await on("/t3 resume");
  assert.match(replies()[0], /No verified settings/);
  stage.issue.comments.nodes.push({ ...saved, lastEditedAt: "now" });
  await on("/t3 resume");
  assert.match(replies()[0], /No verified settings/);
  stage.issue.comments.nodes.push(made(saved.body.replace(/<!-- input [^ ]+ -->/, "<!-- input YmFk -->")));
  await on("/t3 resume");
  assert.match(replies()[0], /Cannot restore settings/);
  stage.issue.comments.nodes.push(saved, made("<!-- t3 program a1b2c3d4 m7 report -->"),
    made("<!-- input fake -->\n\n<!-- t3 program a1b2c3d4 input dead -->", false));
  for (const go of ["/t3 resume", "/t3 Continue"])
    assert.deepEqual({ ...(await on(go)).find(([what]) => what === "start")[2], root: "" }, { root: "", issue: URL, ...owner, program: "a1b2c3d4" });
  assert.match(replies()[0], /program `a1b2c3d4` goes on/);
  await on(`/t3 resume ${JSON.stringify({ goal: huge })}`);
  assert.deepEqual(stage.calls.map(([what]) => what), ["seen", "reply"]);
  assert.match(replies()[0], /PRD.md/);
});

test("a resume takes new settings from its comment: valid ones are merged in, one of the run itself or an invalid one is refused, an edited comment is skipped", async () => {
  assert.deepEqual((await on(patch))[1][2], { root, issue: URL, program: "a1b2c3d4", ...owner, autoMerge: true, epic: { ...owner.epic, reviews: 2 } });
  for (const edits of [
    { milestone: 2 }, { root: "elsewhere" }, { epic: { watcher: "stale" } },
    { milestones: 0 }, { epic: { reviews: 0 } }, { epic: { ciCycles: 0.5 } },
  ]) {
    await on(`/t3 resume ${JSON.stringify(edits)}`);
    assert.ok(!stage.calls.some(([what]) => what === "start"));
    assert.match(replies()[0], /Cannot restore settings/);
  }
  await assert.rejects(on(patch, { truth: { created_at: "then", updated_at: "now" } }), /skipped/);
});

test("the issue of that program starts no second program or epic, and a stop with nothing running says so", async () => {
  for (const start of ["/t3 epic", "/t3 program"]) {
    await on(start);
    assert.match(replies()[0], /belongs to the program `a1b2c3d4`/);
  }
  await on("/t3 stop");
  assert.match(replies()[0], /Nothing runs/);
});

test("the first run can still be untagged when the next command arrives", async () => {
  stage.runs = [run("program", "a1b2c3d4ee")];
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "a1b2c3d4ee"]]);
});

test("a stop is recorded for the chain's first run and reaches its successor: `stop!` cancels it and a resume wakes it", async () => {
  stage.runs = [
    run("program", "old", { tags: ["program-a1b2c3d4"], endedAt: "then" }),
    run("program", "new", { key: successorKey("a1b2c3d4", 2, "old"), status: "paused" }),
    run("program", "other", { key: "a1b2c3d4/m2-other" }),
  ];
  await on("/t3 stop");
  assert.deepEqual(records.get("program-stops/old"), { url: URL + "#issuecomment-7", hard: false, command: 7 });
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "new"]]);
  assert.deepEqual((await on("/t3 resume"))[1], ["wake", "new"]);
});

test("an explicit restart, whose key is unrelated, is found by the full id of its start marker, also under newer comments of the program (the runs above)", async () => {
  stage.issue.comments.nodes.push(made("<!-- t3 program a1b2c3d4 started feed123456789 -->"), made("<!-- t3 program a1b2c3d4 m4 plan -->"));
  stage.runs = [stage.runs[0], run("program", "feed123456789", { key: "github/N8" })];
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "feed123456789"]]);
  stage.issue.comments.nodes.splice(-2);
});

test("a stop waits for the milestone and a shouted one does not: both find the run by the program's tag, ended runs left out", async () => {
  stage.runs = [run("program", "r2", { tags: ["program-a1b2c3d4"] }), run("program", "r1", { tags: ["program-a1b2c3d4"], endedAt: "then" }), run("program", "other")];
  for (const soft of ["/t3 stop", "/t3 Stop\n"]) {
    assert.deepEqual((await on(soft)).map(([what]) => what), ["seen", "reply"]);
    assert.deepEqual([...records], [[`github-commands/${encodeURIComponent(URL)}`, 7],
      ["program-stops/r2", { url: `${URL}#issuecomment-7`, hard: false, command: 7 }]]);
  }
  for (const hard of ["/t3 stop!", "/t3 STOP", "/t3 STOP!!!!!!!!"]) {
    assert.deepEqual(await on(hard), [["seen"], ["cancel", "r2"]]);
    assert.deepEqual(records.get("program-stops/r2"), { url: `${URL}#issuecomment-7`, hard: true });
  }
});

test("a resume wakes what a failed step holds, however deep, and nothing of another program; with nothing failed it only takes a stop back", async () => {
  [top] = stage.runs;
  stage.runs.push(...deep);
  await on(patch);
  assert.match(replies()[0], /only for a new run/);
  assert.deepEqual((await on("/t3 resume")).slice(0, 2), [["seen"], ["wake", "l1"]]);
  deep[1].status = "waiting";
  await on("/t3 resume");
  assert.deepEqual(records.get("program-stops/r2"), { command: 7, url: null, hard: false });
  assert.match(replies()[0], /under way and no step of it failed: it goes on/);
  // A run without its version is left to the program's new run.
  top.retired = true;
  assert.deepEqual((await on("/t3 resume"))[1][2], { root, issue: URL, program: "a1b2c3d4", ...owner });
});

test("a new explicit start replaces the saved input, and omitted models stay omitted", async () => {
  attempt = await save("program", "a1b2c3d4", changed, "bb");
  stage.issue.comments.nodes.push(attempt);
  assert.deepEqual((await on("/t3 resume"))[1][2], { root, issue: URL, program: "a1b2c3d4", ...changed });
});

test("a stopped replacement never inherits permission to merge from its predecessor", async () => {
  const original = [...stage.issue.comments.nodes];
  const prior = stage.runs;
  stage.runs = [run("program", "cc", { tags: top.tags }), run("program", "bb", { tags: top.tags })];
  const refused = async () => {
    stage.calls = [];
    await assert.rejects(program.body({ root, issue: URL, program: "a1b2c3d4", ...changed, autoMerge: false }, { id: "cc" }).run(),
      /still under way/);
  };
  await refused();
  assert.match(replies()[0], /program a1b2c3d4 started cc/);
  assert.match(replies()[1], /program a1b2c3d4 refused cc/);
  stage.issue.comments.nodes.push(...replies().map((body) => ({ ...made(body), url: URL })));
  await refused();
  assert.deepEqual(replies(), []);
  stage.runs = prior;
  const latest = await save("program", "a1b2c3d4", { ...changed, autoMerge: false }, "cc");
  const refusal = async (message) => {
    await on("/t3 resume");
    assert.match(replies()[0], message);
    assert.deepEqual(stage.calls.map(([what]) => what), ["seen", "reply"]);
  };
  await refusal(/No verified settings/);
  stage.issue.comments.nodes.push(latest, made("<!-- t3 program a1b2c3d4 started bb -->"), attempt);
  assert.equal((await on("/t3 resume"))[1][2].autoMerge, false);
  stage.issue.comments.nodes = stage.issue.comments.nodes.filter((c) => c !== latest);
  await refusal(/No verified settings/);
  stage.issue.comments.nodes.push(made(attempt.body.replace("input bb -->", "input cc -->")));
  await refusal(/Cannot restore settings/);
  stage.issue.comments.nodes = original;
  top.retired = false;
});

test("a resume and a stop find the live program, its build and its paused loop behind full pages of ended runs", async () => {
  const ended = (workflow, fields) => Array.from({ length: 500 }, (_, n) =>
    run(workflow, `${workflow}-${n}`, { endedAt: "then", ...fields(n) }));
  recent = [
    ...ended("program", () => ({ tags: top.tags })),
    ...ended("epic", (n) => ({ key: `a1b2c3d4/m4.${n + 5}` })),
    ...ended("review-loop", (n) => ({ key: `e1/build/api-${n}` })),
  ];
  stage.runs = [...recent, ...stage.runs];
  deep[1].status = "paused";
  assert.deepEqual((await on("/t3 resume")).slice(0, 2), [["seen"], ["wake", "l1"]]);
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "r2"], ["cancel", "e1"], ["cancel", "l1"]]);
});

test("a stuck program ends only once a run of it is one T3 has no version of, and then its whole tree is cancelled", async () => {
  cancelled.clear();
  await assert.rejects(endStuck("a1b2c3d4", "new").run(), /still under way/);
  Object.assign(deep[0], { version: 7, retired: true });
  stage.calls = [];
  assert.match((await endStuck("a1b2c3d4", "new").run())[0], /epic@7/);
  assert.deepEqual(stage.calls, [["cancel", "e1"], ["cancel", "l1"], ["cancel", "r2"]]);
});

test("cancellation status alone does not authorize a restart: a failed cleanup stays visible, and the next attempt still finds a dependent loop after its parent was marked cancelled", async () => {
  const stand = run("review-loop", "stand", { key: "r2/stand-fix-4-1", status: "cancelled", endedAt: "then" });
  const writer = run("review-loop", "writer", { key: "r2/e2e-write-4" });
  stage.runs = [run("program", "r2", { tags: top.tags, status: "cancelled", endedAt: "then" }), stand, writer];
  for (const child of [stand, writer]) link({ ...child, parent: "r2" });
  cleanup.set("stand", "failed");
  stage.calls = [];
  await assert.rejects(endStuck("a1b2c3d4", "new").run(), /Cleanup failed.*stand/);
  assert.deepEqual(stage.calls, [["cancel", "writer"], ["cleanup", "stand", "failed"]]);
  cleanup.set("stand", "completed");
  stage.calls = [];
  await endStuck("a1b2c3d4", "new").run();
  assert.deepEqual(stage.calls, [["cleanup", "stand", "completed"]]);
  cleanup.clear();
  cancelled.clear();
  stage.runs = [top];
});

test("a stop from the issue of a milestone cuts the program, and a resume there points to the program's own issue", async () => {
  stage.issue = at(made("Milestone 4\n\n<!-- t3 program a1b2c3d4 m4 -->"), [made("<!-- t3 epic e1 plan -->")]);
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "r2"]]);
  stage.runs[0].endedAt = "then";
  await on("/t3 resume");
  assert.match(replies()[0], /on its own issue/);
  stage.runs[0].endedAt = null;
});

test("a stop from an issue the milestone's epic made cuts the program with the epic it waits for", async () => {
  stage.issue = at(made("<!-- t3 epic e1 api -->"));
  stage.runs.push(...recent.filter((r) => r.workflow === "epic"), run("epic", "e1", { key: "a1b2c3d4/m4", parent: "r2" }));
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "r2"], ["cancel", "e1"]]);
});

test("what is no command gets the list of them", async () => {
  for (const odd of ["/t3", "/t3 program now", "/t3 program!", "/t3 resume!", "/t3 start"]) {
    await on(odd);
    assert.match(replies()[0], /The commands/);
    assert.equal(stage.calls.length, 2);
  }
});

test("one run per comment: a request that is none of a new comment is told apart by GitHub's own delivery id", () => {
  const { key } = command.triggers[0];
  assert.equal(key(asked("x")), "comment-7");
  assert.equal(key(asked("x", { action: "deleted" })), undefined);
  assert.equal(key({ body: '{"zen":"ping"}' }), undefined);
});
