// The settings of a run: read in its first step, kept in its journal, changed by its input and handed to its children
// through T3's store alone.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, afterEach, test } from "node:test";
import { catalogs } from "../support/catalogs.mjs";
import { keep, keepSettings } from "../support/records.mjs";
import { GATE, sandbox } from "../support/repos.mjs";
import { commands, fakeStart, records, replay, validate } from "../support/runtime.mjs";

const { repo, cleanup } = sandbox("run-settings");
after(cleanup);
const stops = [];
T3.stop = (reason) => {
  stops.push(reason);
  return Effect.fail(new Error("stopped"));
};
const { runLink } = await import("../../workflows/src/engine/links.mjs");
const { claim } = await import("../../workflows/src/runs/ownership.mjs");
const { launch } = await import("../../workflows/src/runs/runs.mjs");
const { ROLES, ROLES_OF } = await import("../../workflows/src/settings/roles.mjs");
const { sessionOf, settingsOf } = await import("../../workflows/src/settings/run.mjs");
const { settingsFrom, settingsPath } = await import("../../workflows/src/settings/file.mjs");
const workflows = await Promise.all(["review-loop", "epic", "program"].map(async (name) => (await import(`../../workflows/${name}.mjs`)).default));
const [loop, epic, program] = workflows;

const file = settingsPath();
const save = (...lines) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines.join("\n"));
};
afterEach(() => {
  rmSync(file, { force: true });
  records.clear();
  stops.length = 0;
});
// Nothing of a refused run may start.
const nothingStarts = () => {
  T3.agent = { try: () => assert.fail("a session started") };
  T3.start = () => assert.fail("a run started");
};
// Every pass over the first step of one run.
const started = (input = {}, id = "run") => {
  const history = replay();
  return { history, settle: () => history.run(settingsOf(input, { id })) };
};
const refused = async (input) => {
  await assert.rejects(started(input).settle(), /stopped/);
  assert.equal(stops.length, 1);
  return stops.pop();
};

test("a run keeps the settings it started with, and a later edit reaches new runs only", async () => {
  save("[owner]", 'language = "Dutch"', 't3_url = "https://t3.example.org/"');
  const run = started();
  const settings = await run.settle();
  assert.equal(settings.language, "Dutch");
  assert.deepEqual([...run.history.journal.keys()], ["settings", "settings-kept"]);
  save("[owner]", 'language = "Welsh"');
  assert.deepEqual(await run.settle(), settings);
  assert.match(runLink("run", "run"), /^\[run\]\(https:\/\/t3\.example\.org\/workflows\?run=run\)$/);
  assert.equal((await started({}, "next").settle()).language, "Welsh");
});

test("no workflow takes settings in its input: a snapshot is refused before the run starts, also with a parent", () => {
  const settings = settingsFrom("", file);
  for (const { name, payload } of workflows) {
    const input = { project: "/o/shop", [name === "program" ? "goal" : "task"]: "Export" };
    assert.equal(validate(payload, input), true, name);
    assert.match(validate(payload, { ...input, settings }), /unknown field settings/, name);
  }
  const parent = { run: "p", tag: "t", key: "p/m1" };
  assert.match(validate(loop.payload, { project: "/o/shop", settings, parent: { ...parent, branch: "main" } }), /unknown field settings/);
  assert.match(validate(epic.payload, { project: "/o/shop", settings, parent: { ...parent, lender: "program/p", plan: "", heads: {} } }), /unknown field settings/);
});

test("an invented parent ends at the reservation: its settings are not read and nothing else happens", async () => {
  const project = repo("invented");
  nothingStarts();
  keepSettings("p");
  const before = structuredClone([...records]);
  const parent = { run: "p", tag: "t", key: "p/m1" };
  for (const [{ name, body }, more] of [[loop, { branch: "main" }], [epic, { plan: "", heads: {} }]]) {
    const history = replay();
    const input = { project, task: "Export", parent: { ...parent, ...more } };
    await assert.rejects(history.run(body(input, { id: "stray" })), new RegExp(`No reservation for ${name} p/m1 from p to stray`));
    assert.deepEqual([...history.journal.keys()], [], name);
    // The reservation of another run is no proof either.
    records.set(`children/${name}/p/m1`, { parent: "p", workflow: name, key: "p/m1", id: "real" });
    await assert.rejects(replay().run(body(input, { id: "stray" })), /No reservation/, name);
    records.delete(`children/${name}/p/m1`);
  }
  assert.deepEqual([...records], before);
});

test("a real child keeps the settings its parent started with, after an edit of the file, a restart and the end of the parent's record", async () => {
  const project = repo("child", { files: { "t3.json": GATE } });
  save("[owner]", 'language = "Dutch"', "[roles.coder]", 'model = "gpt-6-luna"');
  await started({ roles: { reviewer: { model: "sonnet" } } }, "parent").settle();
  await claim(project, { id: "parent" }).run();
  commands.runs = { parent: { run: { endedAt: null }, steps: [] } };
  T3.runs = () => Effect.succeed([]);
  let handed;
  T3.start = fakeStart((_, input) => {
    handed = input;
    return { runId: "child" };
  });
  await launch({ run: "parent", tag: "m1" }, "loop-1", "review-loop", "parent/m1", { project, task: "Export", worktree: project, parent: { branch: "main" } }).run();
  assert.ok(!("settings" in handed));

  save("this is no TOML");
  const child = replay();
  const sessions = [];
  let interrupted = true;
  T3.agent = child.agent((name, { brief, model }) => {
    sessions.push([name, model.model]);
    if (name === "reviewer-1" && interrupted) throw new Error("T3 restarted");
    if (name === "summary") assert.match(brief, /in Dutch/);
    return { outcome: "done", value: name === "coder-1" ? { status: "done", report: "ready", observations: [] }
      : name === "summary" ? { summary: "done" } : { score: 9, findings: [], review: "", observations: [] } };
  });
  const play = () => child.run(loop.body(handed, { id: "child" }));
  await assert.rejects(play(), /T3 restarted/);
  assert.deepEqual([...child.journal.keys()].slice(0, 2), ["handoff/0", "settings"]);
  save("[roles.reviewer]", 'model = "haiku"');
  records.delete("run-settings/parent");
  interrupted = false;
  assert.equal((await play()).disposition, "passed");
  assert.deepEqual(sessions, [["coder-1", "gpt-6-luna"], ["reviewer-1", "sonnet"], ["reviewer-1", "sonnet"], ["summary", "gpt-6.1-terra"]]);
});

test("a child whose parent left no settings stops with that reason and does not fall back to the file", async () => {
  nothingStarts();
  const project = repo("orphan");
  records.set("children/review-loop/p/m1", { parent: "p", workflow: "review-loop", key: "p/m1", id: "orphan" });
  const history = replay();
  await assert.rejects(history.run(loop.body({ project, task: "Export", parent: { run: "p", tag: "t", key: "p/m1", branch: "main" } }, { id: "orphan" })), /stopped/);
  assert.deepEqual([...history.journal.keys()], ["handoff/0", "settings"]);
  assert.match(stops.pop(), /The run p that started this one left no settings for it/);
});

test("an epic and a program keep their settings, with the roles of their input, for the runs they start until they have ended", async () => {
  const project = repo("parents");
  nothingStarts();
  save("[owner]", 'language = "Dutch"');
  // Limits that are refused end each run right after its settings.
  const input = { project, ciCycles: 0, roles: { reviewer: { effort: "max" } } };
  const kept = (id) => records.get(`run-settings/${id}`)?.settings;
  for (const [{ body, onEnd }, more] of [[epic, { task: "Export" }], [program, { goal: "Export" }]]) {
    const history = replay();
    await assert.rejects(history.run(body({ ...input, ...more }, { id: "own" })), /stopped/);
    assert.deepEqual([...history.journal.keys()], ["settings", "settings-kept"]);
    assert.deepEqual([kept("own").language, kept("own").roles.reviewer], ["Dutch", { client: "claude", model: "opus", effort: "max" }]);
    await onEnd({ project }, { id: "own", outcome: "stopped" }).run();
    assert.equal(kept("own"), undefined);
  }
  // An epic of a program hands on what it got.
  const settings = settingsFrom('[owner]\nlanguage = "Welsh"', file);
  keep("p", settings);
  records.set("children/epic/p/m1", { parent: "p", workflow: "epic", key: "p/m1", id: "own" });
  await assert.rejects(replay().run(epic.body({ project, task: "Export", ciCycles: 0, parent: { run: "p", tag: "t", key: "p/m1", plan: "", heads: {} } }, { id: "own" })), /stopped/);
  assert.deepEqual(kept("own"), settings);
});

test("the roles of the input go over the settings field by field, and the other roles stay", async () => {
  save("[roles.reviewer]", 'model = "sonnet"', 'effort = "low"');
  const { roles } = await started({ roles: { reviewer: { effort: "max" }, qa: { client: "claude", model: "haiku" } } }).settle();
  assert.deepEqual(roles, {
    ...ROLES,
    reviewer: { client: "claude", model: "sonnet", effort: "max" },
    qa: { client: "claude", model: "haiku", effort: "medium" },
  });
});

test("settings or an input that cannot be used stop the run, and the reason names the key", async () => {
  save("[roles.coder]", "effort = 3");
  assert.match(await refused({}), /settings\.toml: roles\.coder\.effort must name an effort/);
  save("[roles.coder]", 'model = "no-such-model"', "[roles.reviewer]", 'model = "claude-made-up"');
  const both = await refused({});
  assert.match(both, /roles\.coder\.model: codex has no model no-such-model/);
  assert.match(both, /roles\.reviewer\.model: claudeAgent has no model claude-made-up/);
  save("");
  assert.match(await refused({ roles: { coder: { client: "gemini" } } }), /The run's input: roles\.coder\.client must be claude or codex/);
  assert.match(await refused({ roles: { coder: { client: "claude" } } }), /roles\.coder\.model: claudeAgent has no model gpt-6\.3-astra/);
  assert.match(await refused({ roles: { qa: { model: "gpt-6-luna", effort: "ultra" } } }), /roles\.qa\.effort: gpt-6-luna on codex takes .*max, not ultra/);
  const planReviewers = [{ effort: "max" }, { client: "codex" }, { model: "haiku", effort: "ultra" }];
  const reason = await refused({ planReviewers });
  assert.doesNotMatch(reason, /planReviewers\[0\]/);
  assert.match(reason, /planReviewers\[2\]\.effort: claude-haiku-5-5 .* not ultra/);
  assert.match(reason, /planReviewers\[1\]\.model: codex has no model opus/);
});

test("a run checks the roles it can start sessions for, its reviewers of the plan included, and no other", async (t) => {
  const { claudeAgent } = catalogs;
  t.after(() => { catalogs.claudeAgent = claudeAgent; });
  catalogs.claudeAgent = { ...claudeAgent, installed: false, status: "error" };
  const codex = { client: "codex", model: "gpt-6.3-astra" };
  const settle = (name, input) => replay().run(settingsOf(input, { id: name }, ROLES_OF[name]));
  await settle("review-loop", { roles: { reviewer: codex } });
  await assert.rejects(settle("review-loop", {}), /stopped/);
  assert.match(stops.pop(), /instances\.claude: .*did not find the program of claude/);
  const alone = { planReviewers: [codex], roles: { scout: codex, seam: codex, reviewer: codex } };
  await settle("epic", alone);
  await assert.rejects(settle("epic", { ...alone, planReviewers: undefined }), /stopped/);
  const seams = { roles: { ...alone.roles, seam_reviewer: { client: "claude", model: "opus" } } };
  await assert.rejects(settle("epic", { ...alone, ...seams }), /stopped/);
  await settle("epic", { ...alone, ...seams, seamReview: false });
});

test("a role or field the input misspells is refused before the run starts, and never dropped", () => {
  for (const { name, payload } of workflows) {
    const input = { project: "/o/shop", [name === "program" ? "goal" : "task"]: "Export" };
    assert.match(validate(payload, { ...input, reviewz: 3 }), /unknown field reviewz.*reviews/s, name);
    assert.equal(validate(payload, { ...input, roles: { seam_reviewer: { effort: "low" } } }), true, name);
    assert.match(validate(payload, { ...input, roles: { seamReviewer: { effort: "low" } } }), /unknown key seamReviewer.*roles/s, name);
    assert.match(validate(payload, { ...input, roles: { reviewer: { modle: "opus" } } }), /unknown key modle.*reviewer/s, name);
    if (name !== "review-loop")
      assert.match(validate(payload, { ...input, planReviewers: [{ modle: "opus" }] }), /unknown key modle.*planReviewers/s, name);
  }
});

test("every workflow reads its settings first: unusable ones end it before a session, a child or a write", async () => {
  const project = repo("shop");
  nothingStarts();
  save("[roles.coder]", 'effort = "extreme"');
  for (const { name, body } of workflows) {
    const history = replay();
    await assert.rejects(history.run(body({ project, task: "Export", goal: "Export" }, { id: `first-${name}` })), /stopped/, name);
    assert.deepEqual([...history.journal.keys()], ["settings"], name);
    assert.match(stops.pop(), /roles\.coder\.effort/, name);
  }
});

test("an instance T3 does not have, one of the other client and one turned off each end the run before a session, by its key", async (t) => {
  const t3 = join(process.env.HOME, ".t3/userdata");
  mkdirSync(t3, { recursive: true });
  t.after(() => rmSync(t3, { recursive: true }));
  const providerInstances = { "claude-coder": { driver: "claudeAgent" }, "codex-coder": { driver: "codex", enabled: true }, idle: { driver: "codex", enabled: false } };
  Object.assign(catalogs, { "claude-coder": { ...catalogs.claudeAgent, instanceId: "claude-coder" }, "codex-coder": { ...catalogs.codex, instanceId: "codex-coder" } });
  t.after(() => { for (const id of ["claude-coder", "codex-coder"]) delete catalogs[id]; });
  writeFileSync(join(t3, "settings.json"), JSON.stringify({ workflowsEnabled: true, providerInstances }));
  save("[instances]", 'claude = "claude-coder"', 'codex = "codex-coder"');
  assert.deepEqual((await started().settle()).instances, { claude: "claude-coder", codex: "codex-coder" });
  for (const [line, reason] of [
    ['claude = "claude-codr"', /instances\.claude: T3 has no provider instance claude-codr\. For this client it has claudeAgent, claude-coder/],
    ['codex = "claude-coder"', /instances\.codex: claude-coder runs claudeAgent, not codex\. Choose one of codex, codex-coder, idle/],
    ['codex = "idle"', /instances\.codex: idle is turned off in T3/],
  ]) {
    save("[instances]", line);
    assert.match(await refused(), reason);
  }
  // No role uses the client, so its instance does not matter.
  save("[instances]", 'codex = "gone"', ...Object.keys(ROLES).flatMap((role) => [`[roles.${role}]`, 'client = "claude"', 'model = "opus"', 'effort = "high"']));
  await started().settle();
  assert.match(await refused({ planReviewers: [{ client: "codex", model: "gpt-6.3-astra" }] }), /instances\.codex/);
  writeFileSync(join(t3, "settings.json"), "{");
  assert.match(await refused(), /Cannot read the provider instances of T3/);
});

test("a session gets the instance, model and effort of its role, a choice of its own over them, and the preset its duty needs", () => {
  const settings = settingsFrom('[instances]\nclaude = "claude-coder"\n[roles.reviewer]\neffort = "max"\n', file);
  assert.deepEqual(sessionOf(settings, "reviewer"), {
    client: "claude", model: { instanceId: "claude-coder", model: "opus", options: [{ id: "effort", value: "max" }] }, preset: "coder",
  });
  assert.deepEqual(sessionOf(settings, "plan_reviewer", { client: "codex", model: "gpt-6.3-astra" }), {
    client: "codex", model: { instanceId: "codex", model: "gpt-6.3-astra", options: [{ id: "reasoningEffort", value: "high" }] }, preset: "coder",
  });
  const utility = Object.keys(ROLES).filter((role) => sessionOf(settings, role).preset === "utility");
  assert.deepEqual(utility, ["qa", "summarizer"]);
});
