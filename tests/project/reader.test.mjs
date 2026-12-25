// Whether a review on Codex could write: the hook a person sets up is looked for on each instance that reviews run on, and
// it is tried. Codex is a script that answers as its app server does, only while its input is open.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { GATE, mapOf, sandbox } from "../support/repos.mjs";
import { commands, fakeAgent, readOnlyHook, records } from "../support/runtime.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const { checkReader, checkReaders, hookCommand } = await import("../../workflows/src/project/reader.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");
const { attempt } = await import("../../workflows/src/sessions/brief.mjs");
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { default: epic } = await import("../../workflows/epic.mjs");

const { dir, repo, cleanup } = sandbox("reader");
after(cleanup);
beforeEach(() => { commands.hooks = [readOnlyHook]; records.clear(); });

// Codex at `file`, which has `hooks` and notes the home it was started with.
const codex = (file, hooks) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, String.raw`#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(`${file}.home`)}, process.env.CODEX_HOME ?? "");
const input = createInterface({ input: process.stdin });
input.on("close", () => process.exit());
input.on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === 1) console.log('{"method":"status"}\n{"id":1,"result":{}}');
  if (method !== "hooks/list" || params.cwds.length !== 1) return;
  const answer = JSON.stringify({ id, result: { data: [{ cwd: params.cwds[0], hooks: ${JSON.stringify(hooks)} }] } }) + "\n";
  process.stdout.write(answer.slice(0, 20));
  setTimeout(() => process.stdout.write(answer.slice(20)), 20);
});
`, { mode: 0o755 });
  return file;
};
const instance = (config) => {
  const file = join(process.env.HOME, ".t3/userdata/settings.json");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ providerInstances: { "codex-coder": { driver: "codex", config } } }));
};

test("an instance of Codex may review once its own home has the trusted hook, which refuses a patch when it is tried", async () => {
  assert.equal(readOnlyHook.command.split("/").at(-1), hookCommand.split("/").at(-1));
  const binaryPath = codex(join(dir, "good/codex.mjs"), [{ ...readOnlyHook, eventName: "stop" }, readOnlyHook]);
  instance({ binaryPath, homePath: "~/coder" });
  await checkReader("codex", "codex-coder", dir);
  assert.equal(readFileSync(`${binaryPath}.home`, "utf8"), join(process.env.HOME, "coder"));
});

test("a hook that is missing, not trusted, turned off, for some tools alone or without effect keeps Codex from a review, and the reason says what to do", async () => {
  const idle = join(dir, "idle/read-only.mjs");
  mkdirSync(join(idle, ".."), { recursive: true });
  writeFileSync(idle, "");
  for (const [name, hooks, why] of [
    ["none", [], /lacks the hook/],
    ["other", [{ ...readOnlyHook, command: "true" }], /lacks the hook/],
    ["untrusted", [{ ...readOnlyHook, trustStatus: "untrusted" }], /is not trusted, is turned off or leaves tools out/],
    ["changed", [{ ...readOnlyHook, trustStatus: "modified" }], /is not trusted/],
    ["off", [{ ...readOnlyHook, enabled: false }], /is turned off/],
    ["late", [{ ...readOnlyHook, async: true }], /is not trusted/],
    ["partial", [{ ...readOnlyHook, matcher: "Bash" }], /leaves tools out/],
    ["idle", [{ ...readOnlyHook, command: `node '${idle}'` }], /does not refuse a patch/],
    ["gone", [{ ...readOnlyHook, command: `node '${dir}/gone/read-only.mjs'` }], /does not refuse a patch/],
  ]) {
    instance({ binaryPath: codex(join(dir, name, "codex.mjs"), hooks) });
    await assert.rejects(checkReader("codex", "codex-coder", dir), (error) => why.test(error.message) &&
      /^Codex on the instance codex-coder could write in a session that only reads: .*docs\/clients\.md#let-codex-review$/.test(error.message), name);
  }
  instance({ binaryPath: join(dir, "absent/codex") });
  await assert.rejects(checkReader("codex", "codex-coder", dir), /The instance codex-coder has no Codex/);
});

test("a Codex that T3 installed itself is asked where the instance names a program that is not there", async () => {
  const tools = join(process.env.HOME, ".t3/tools/codex");
  codex(join(tools, "1.2.3/bin/codex"), [readOnlyHook]);
  writeFileSync(join(tools, "active.json"), '{"version":"1.2.3"}');
  instance({ binaryPath: join(dir, "absent/codex"), setupMode: "managed" });
  await checkReader("codex", "codex-coder", dir);
});

test("only the instances that the reading roles of a workflow run on are asked", async () => {
  commands.hooks = [];
  const settings = (text) => settingsFrom(text, "settings.toml");
  const usual = settings("");
  const claude = settings('[roles.seam_reviewer]\nclient = "claude"\nmodel = "opus"\n[roles.architect]\nclient = "claude"\nmodel = "opus"\n');
  const asked = (of, input) => checkReaders(of, input, dir).then(() => "free", (error) => /could write/.test(error.message) ? "refused" : error);
  assert.equal(await asked(usual, { workflow: "review-loop" }), "free");
  assert.equal(await asked(usual, { workflow: "epic" }), "refused"); // the reviewer of its interfaces
  assert.equal(await asked(usual, { workflow: "epic", seamReview: false }), "free");
  assert.equal(await asked(usual, { workflow: "epic", seamReview: false, planReviewers: [{}, { client: "codex", model: "gpt-6.1-terra" }] }), "refused");
  assert.equal(await asked(usual, { workflow: "program", alone: true }), "refused"); // the architect also reviews the goal
  assert.equal(await asked(claude, { workflow: "epic" }), "free");
  assert.equal(await asked(claude, { workflow: "program" }), "free");
});

test("a run whose reviews could write ends before its first session, and says so", async () => {
  T3.agent = fakeAgent((name) => assert.fail(`started ${name}`));
  commands.hooks = [];
  const shop = repo("shop", { files: { "t3.json": GATE, "engineering/platform.toml": mapOf("api") }, origin: true });
  repo("api", { files: { "t3.json": GATE }, origin: true });
  await assert.rejects(epic.body({ project: shop, task: "Export" }, { id: "guard-epic" }).run(), /codex could write in a session that only reads/);
  const roles = { reviewer: { client: "codex", model: "gpt-6.3-astra" } };
  await assert.rejects(loop.body({ project: shop, task: "Export", roles }, { id: "guard-loop" }).run(), /codex could write in a session that only reads/);
});

test("a hook that went after the run started stops the next review on Codex before it begins", async () => {
  T3.agent = fakeAgent((name) => assert.fail(`started ${name}`));
  commands.hooks = [];
  const web = repo("web", { files: { "a.txt": "1" } });
  const start = attempt("late", "review", { client: "codex", model: { instanceId: "codex" }, preset: "coder", project: web, reads: { repo: web, commit: "HEAD" }, brief: "Review it." });
  await assert.rejects(start.run(), /codex could write/);
  assert.ok(!existsSync(join(web, ".claude")));
});
