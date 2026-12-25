// The settings of a run: read in its first step, kept in its journal, changed by its input and handed to its children.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, afterEach, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { replay, validate } from "../support/runtime.mjs";

const { repo, cleanup } = sandbox("run-settings");
after(cleanup);
const stops = [];
T3.stop = (reason) => {
  stops.push(reason);
  return Effect.fail(new Error("stopped"));
};
const { runLink } = await import("../../workflows/src/engine/links.mjs");
const { ROLES } = await import("../../workflows/src/settings/roles.mjs");
const { sessionOf, settingsOf } = await import("../../workflows/src/settings/run.mjs");
const { settingsFrom, settingsPath } = await import("../../workflows/src/settings/file.mjs");
const workflows = await Promise.all(["review-loop", "epic", "program"].map(async (name) => (await import(`../../workflows/${name}.mjs`)).default));

const file = settingsPath();
const save = (...lines) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines.join("\n"));
};
afterEach(() => {
  rmSync(file, { force: true });
  stops.length = 0;
});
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
  assert.deepEqual([...run.history.journal.keys()], ["settings"]);
  save("[owner]", 'language = "Welsh"');
  assert.deepEqual(await run.settle(), settings);
  assert.match(runLink("run", "run"), /^\[run\]\(https:\/\/t3\.example\.org\/workflows\?run=run\)$/);
  assert.equal((await started({}, "next").settle()).language, "Welsh");
});

test("a child takes its parent's settings as they are and never reads the file", async () => {
  save("[owner]", 'language = "Dutch"', "[roles.reviewer]", 'effort = "max"');
  const settings = await started().settle();
  save("this is no TOML");
  assert.deepEqual(await started({ settings }, "child").settle(), settings);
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
  save("[roles.coder]", 'effort = "extreme"');
  assert.match(await refused({}), /settings\.toml: roles\.coder\.effort must be one of/);
  save("");
  assert.match(await refused({ roles: { coder: { client: "claude" } } }), /The run's input: roles\.coder\.model: gpt-6\.3-astra does not run on the client claude/);
  const planReviewers = [{ effort: "max" }, { client: "codex" }, { model: "gpt-6.1-terra" }];
  const reason = await refused({ planReviewers });
  assert.doesNotMatch(reason, /planReviewers\[0\]/);
  assert.match(reason, /planReviewers\[1\]\.model: opus does not run.*; planReviewers\[2\]\.model: gpt-6\.1-terra does not run/);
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
  T3.agent = { try: () => assert.fail("a session started") };
  T3.start = () => assert.fail("a run started");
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
    model: { instanceId: "claude-coder", model: "opus", options: [{ id: "effort", value: "max" }] }, preset: "coder",
  });
  assert.deepEqual(sessionOf(settings, "plan_reviewer", { client: "codex", model: "gpt-6.3-astra" }), {
    model: { instanceId: "codex", model: "gpt-6.3-astra", options: [{ id: "reasoningEffort", value: "high" }] }, preset: "coder",
  });
  const utility = Object.keys(ROLES).filter((role) => sessionOf(settings, role).preset === "utility");
  assert.deepEqual(utility, ["qa", "summarizer"]);
});
