// The input a run was started with, as `/t3 resume` finds it again: in T3's store, or sealed on the issue for a new T3.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  at, did, link, loseStore, made, on, removeFiles, replies, root, run, save, scene, signedMade, stage, startedWith, URL,
} from "../support/commands.mjs";
import { plain } from "../support/records.mjs";
import { commands, fakeStep, git, records } from "../support/runtime.mjs";

after(removeFiles);
mkdirSync(join(root, "private"));
writeFileSync(join(root, "private/PRD.md"), "Goal");
for (const args of [["add", "private"], ["commit", "-qm", "docs: goal"], ["branch", "-f", "stable"]]) git(root, ...args);
const { default: program } = await import("../../workflows/program.mjs");
const id = "a1b2c3d4";
const tags = [`program-${id}`];
const huge = "я".repeat(24_000);
const owner = { goal: "private/PRD.md", base: "stable", autoMerge: false, milestones: 8, approvePlan: true, ciCycles: 6, reviews: 4,
  planReviewers: [], seamReview: false, roles: { qa: { model: "gpt-6.3-astra", effort: "high" }, scout: { client: "codex", model: "gpt-6.1-terra" } } };
const again = { project: root, issue: URL, program: id };
const sealed = { identity: true };
const issueOf = (...comments) => at(made(`Goal.\n\n<!-- t3 program ${id} -->`), comments);
// An ended program with its input saved by its run: what `/t3 resume` starts from.
const ended = async (options, input = owner, by = "aa") => {
  scene(issueOf(), [], options);
  stage.issue.comments.nodes.push(await save("program", id, input, by));
};
const refused = async (body, message) => {
  await on(body);
  assert.match(replies()[0], message);
  assert.deepEqual(did(), ["seen", "reply"]);
};
// A run of the program, cut off once it has read the issue and kept its input: at its prompts.
const begin = async (runId, input) => {
  T3.step = fakeStep((name, _, body) => name === "prompts" ? Effect.fail(new Error("cut"))
    : name === "resume" ? Effect.succeed({ outcome: "done", value: { milestone: 7, attempt: 1, report: null, again: null, repos: {}, heads: {} } }) : body);
  stage.calls = [];
  await assert.rejects(program.body({ project: root, issue: URL, ...owner, thread: "gone", token: "private", ...input }, { id: runId }).run(), /cut/);
  return replies();
};

test("a program saves its input once, with nothing of the run itself or in plain text, and the run of a later milestone does not replace it", async () => {
  scene(issueOf(), [], sealed);
  const [body, ...more] = await begin(`${id}ee`, {});
  assert.deepEqual(more, []);
  assert.match(plain(body), /<!-- input \S+ -->\n\n<!-- t3 program a1b2c3d4 input a1b2c3d4ee -->$/);
  assert.doesNotMatch(body, /private|token|thread|worktrees|autoMerge/);
  assert.deepEqual(records.get(`inputs/program/${id}/${id}ee ${URL}`), owner);
  stage.issue.comments.nodes.push(made(body));
  stage.runs.push(run("program", "bb", { key: `${id}/m7/${id}ee`, by: `${id}ee` }));
  link(stage.runs[0]);
  assert.deepEqual(await begin("bb", { program: id, milestones: 2, chain: { first: `${id}ee`, milestone: 7, report: "old" } }), []);
  await loseStore();
  stage.runs = [];
  for (const go of ["/t3 resume", "/t3 Continue"]) {
    await on(go);
    assert.deepEqual(startedWith(), { ...again, ...owner });
    assert.match(replies()[0], /program `a1b2c3d4` goes on/);
  }
});

test("without an identity T3's store alone keeps the input: a resume restores it from there, and in a new T3 it answers and starts nothing", async () => {
  await ended();
  assert.doesNotMatch(stage.issue.comments.nodes[0].body, /<!-- input /);
  await on("/t3 resume");
  assert.deepEqual(startedWith(), { ...again, ...owner });
  await loseStore();
  // Nothing proves there which program the issue belongs to.
  await refused("/t3 resume", /Nothing this T3 can vouch for was started on this issue/);
});

test("a sealed copy opens only with the identity of the settings", async () => {
  await ended(sealed);
  const { issue } = stage;
  scene(issue);
  await refused("/t3 resume", /Cannot restore the settings/);
});

test("only a sealed input the run itself wrote, unedited and for that run, is restored", async () => {
  await ended(sealed);
  await loseStore();
  const { nodes } = stage.issue.comments;
  const [saved] = nodes.splice(0);
  nodes.push(await signedMade(`<!-- t3 program ${id} started aa -->`), made(saved.body, false));
  await refused("/t3 resume", /no settings/);
  nodes.push({ ...saved, lastEditedAt: "now" });
  await refused("/t3 resume", /no settings/);
  // The account wrote it, and the public half of the key is enough to seal a text. Only the signature tells it.
  const broken = saved.body.replace(/<!-- input [^ ]+ -->/, "<!-- input YmFk -->");
  nodes.push(made(broken));
  await refused("/t3 resume", /no settings/);
  nodes.push(await signedMade(broken.replace(/^<!-- proof .+\n/, "")));
  await refused("/t3 resume", /Cannot restore/);
  nodes.splice(1);
  nodes.push(saved, await signedMade(`<!-- t3 program ${id} m7 report -->`), made(`<!-- input fake -->\n\n<!-- t3 program ${id} input dead -->`, false));
  await on("/t3 resume");
  assert.deepEqual(startedWith(), { ...again, ...owner });
  nodes.push(await signedMade(saved.body.replace(/^<!-- proof .+\n/, "").replace("input aa -->", "input bb -->")));
  await refused("/t3 resume", /Cannot restore/);
});

test("a resume takes changed settings from its comment, each in place of the saved one", async () => {
  await ended();
  await on('/t3 resume {"reviews":2,"autoMerge":true,\n"roles":{"reviewer":{"model":"sonnet"}}}');
  assert.deepEqual(startedWith(), { ...again, ...owner, reviews: 2, autoMerge: true, roles: { reviewer: { model: "sonnet" } } });
});

test("a change that is no setting of the owner, unknown or impossible starts nothing", async () => {
  await ended();
  for (const change of [
    { milestone: 2 }, { project: "elsewhere" }, { program: "other" }, { chain: { first: "x", milestone: 9, report: "" } }, { epic: { reviews: 2 } },
    { milestones: 0 }, { reviews: 0 }, { ciCycles: 0.5 }, { reviews: "2" },
    { roles: { reviwer: { model: "sonnet" } } }, { roles: { reviewer: { modle: "sonnet" } } },
    { roles: { reviewer: { client: "codex", model: "sonnet" } } }, { roles: { coder: { effort: "most" } } }, { planReviewers: [{ client: "other" }] },
  ]) {
    await refused(`/t3 resume ${JSON.stringify(change)}`, /Cannot restore the settings of `a1b2c3d4`/);
    assert.doesNotMatch(replies()[0], /elsewhere|other|reviwer|modle|sonnet/);
  }
});

test("a new task or goal without text is refused before anything ends", async () => {
  for (const text of ["", "  \n"]) {
    await ended();
    await refused(`/t3 resume ${JSON.stringify({ goal: text })}`, /Cannot restore the settings/);
    scene(at(made("Feature", false), [made("<!-- t3 epic e1 started e1 -->")]), [run("epic", "e1", { version: 1, retired: true })]);
    stage.issue.comments.nodes.push(await save("epic", "e1", { task: "Sell things" }));
    await refused(`/t3 resume ${JSON.stringify({ task: text })}`, /Cannot restore the settings/);
  }
});

test("a run T3 has no version of is left to a new one, with the saved input", async () => {
  await ended();
  stage.runs = [run("program", "r2", { tags, retired: true })];
  await on("/t3 resume");
  assert.deepEqual(startedWith(), { ...again, ...owner });
});

test("a new explicit start replaces the saved input, and what it left out stays out", async () => {
  await ended();
  const changed = { goal: "changed", autoMerge: true, approvePlan: false };
  stage.issue.comments.nodes.push(await save("program", id, changed, "bb"));
  await on("/t3 resume");
  assert.deepEqual(startedWith(), { ...again, ...changed });
});

test("a replacement that was refused before it saved its input never inherits permission to merge from the run before", async () => {
  await ended(undefined, { goal: "changed", autoMerge: true }, "bb");
  const { nodes } = stage.issue.comments;
  const start = async () => {
    stage.calls = [];
    await assert.rejects(program.body({ ...again, goal: "changed", autoMerge: false }, { id: "cc" }).run(), /still under way/);
    return replies();
  };
  stage.runs = [run("program", "cc", { tags }), run("program", "bb", { tags })];
  const told = await start();
  assert.match(told[0], /program a1b2c3d4 started cc/);
  assert.match(told[1], /program a1b2c3d4 refused cc/);
  nodes.push(...told.map((body) => made(body)));
  assert.deepEqual(await start(), []); // a replay says nothing twice
  stage.runs = [];
  await on("/t3 resume");
  assert.equal(startedWith().autoMerge, false);
  // It had not reached the issue, where alone another T3 finds it.
  for (const key of [...records.keys()]) if (key.startsWith("inputs/")) records.delete(key);
  await refused("/t3 resume", /no settings/);
  nodes.push(await save("program", id, { goal: "changed", autoMerge: false }, "cc"), made(`<!-- t3 program ${id} started bb -->`));
  await on("/t3 resume");
  assert.equal(startedWith().autoMerge, false);
});

test("a sealed input too large by its UTF-8 bytes, its JSON escaping or the overhead of age is refused, and the refusal carries none of it", async () => {
  scene(at(made(huge, false)), [], sealed);
  for (const [name, advice] of [["program", /PRD.md/], ["epic", /shorter `task`.*link/]]) {
    await refused(`/t3 ${name}`, advice);
    assert.doesNotMatch(replies()[0], /я/);
  }
  const told = [];
  const seal = (task) => save("epic", "e1", { task }).catch((error) => { told.push(...replies()); throw error; });
  try {
    commands.sealed = 0;
    await assert.rejects(seal(huge), /stopped: .*shorter/);
    await assert.rejects(seal('"'.repeat(24_000)), /stopped: .*shorter/);
    await assert.rejects(seal("private"), /age cannot use the SSH key commands\.identity names/);
    commands.sealed = 45_000;
    await assert.rejects(seal("private"), /stopped: .*shorter/);
    assert.equal(told.length, 3);
    assert.doesNotMatch(told.join(""), /private|я|<!-- input /);
    commands.sealed = 44_900;
    assert.match(plain((await seal("private")).body), /<!-- input .* -->\n\n<!-- t3 epic e1 input e1 -->$/);
  } finally {
    commands.sealed = undefined;
  }
  await ended(sealed);
  await refused(`/t3 resume ${JSON.stringify({ goal: huge })}`, /PRD.md/);
});

test("without an identity nothing is sealed, so a long goal starts and is kept whole", async () => {
  scene(at(made(huge, false)));
  await on("/t3 program");
  assert.equal(startedWith().goal, `A shop\n\n${huge}`);
  await ended(undefined, { goal: huge });
  await on("/t3 resume");
  assert.equal(startedWith().goal, huge);
});
