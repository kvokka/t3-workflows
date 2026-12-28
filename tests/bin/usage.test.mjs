// The counts of tokens, context and hints (bin/usage.mjs), on a database with T3's tables. Each test fills one of its own.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs, { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mock, test } from "node:test";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { contextMarkdown, markdown, reportMarkdown, usage } from "../../workflows/bin/usage.mjs";
import { toolPath } from "../../workflows/src/engine/tools.mjs";
import "../support/runtime.mjs";
const { step, toText } = await import("../../workflows/src/engine/step.mjs");

const u = (model, input, cached, created, output, status = "complete") => ({
  models: [model],
  inputTokens: input,
  cachedInputTokens: cached,
  cacheCreationTokens: created,
  outputTokens: output,
  reasoningTokens: 1,
  usageStatus: status,
});
const usageLine = (input, read, write) => ({ message: { model: "haiku", usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: 0 } } });
const call5m = (id, input, read, write, output) => ({
  message: { id, model: "haiku", usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: output, cache_creation: { ephemeral_5m_input_tokens: write } } },
});
const offers = { proposed: 3, accepted: 2, rejected: 1, confirmed: 0, reused: 0, withdrawn: 0 };
const helper = { title: "helper", childThreadId: "child", driver: "codex", origin: "provider_native" };
const walk = { title: "walk", driver: "claudeAgent", origin: "provider_native", nativeItemRef: { nativeId: "a1" } };
const turnId = (thread, ordinal) => `run:thread:${thread}:ordinal:${ordinal}`;

// An empty database of T3 and a folder for the transcripts of Claude Code.
const empty = (t) => {
  const projects = mkdtempSync(join(tmpdir(), "usage-"));
  t.after(() => rmSync(projects, { recursive: true, force: true }));
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE workflow_runs (run_id TEXT, workflow TEXT, idempotency_key TEXT, input_json TEXT);
    CREATE TABLE workflow_steps (run_id TEXT, name TEXT, kind TEXT, thread_id TEXT, turn_id TEXT, attempts INTEGER DEFAULT 1, status TEXT, result_json TEXT, PRIMARY KEY (run_id, name));
    CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT);
    CREATE TABLE orchestration_v2_projection_provider_turns (thread_id TEXT, ordinal INTEGER, started_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_events (sequence INTEGER PRIMARY KEY, stream_id TEXT, application_event_version INTEGER, aggregate_kind TEXT, event_type TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items (thread_id TEXT, run_id TEXT, type TEXT, ordinal INTEGER, payload_json TEXT);`);
  const insert = (sql) => (...values) => db.prepare(`INSERT INTO ${sql}`).run(...values);
  const journal = (id, name, result, status = "completed") =>
    insert("workflow_steps (run_id, name, kind, status, result_json) VALUES (?, ?, 'step', ?, ?)")(id, name, status, JSON.stringify(result));
  return {
    db, projects, journal,
    count: (id) => usage(db, id, projects),
    // A session of a loop whose tokens count for nothing here.
    began: (id, name) => insert("workflow_steps (run_id, name, kind, thread_id) VALUES (?, ?, 'agent', 'began')")(id, name),
    // A child names the run that waits for it in its input.
    run: (id, workflow, key, parent) => insert("workflow_runs VALUES (?, ?, ?, ?)")(id, workflow, key,
      JSON.stringify(parent ? { parent: { run: parent, tag: "m1", key } } : {})),
    // A step starts turn `ordinal` of its thread.
    step: (id, name, thread, ordinal = 1) =>
      insert("workflow_steps (run_id, name, kind, thread_id, turn_id) VALUES (?, ?, 'agent', ?, ?)")(id, name, thread, turnId(thread, ordinal)),
    // `context` is the size of the context at the turn's last call.
    turn: (thread, ordinal, used, context) =>
      insert("orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?)")(thread, ordinal, `2026-01-01T00:00:0${ordinal}Z`, JSON.stringify({
        ...(used && { turnTokenUsage: used }),
        ...(context && { tokenUsage: { inputTokens: context, promptCacheTtlMs: 300000 } }),
      })),
    // Each call leaves the size of the context; the first record of a turn, before its first call, has none.
    call: (thread, ordinal, size, model) =>
      insert("orchestration_events (stream_id, application_event_version, aggregate_kind, event_type, payload_json) VALUES (?, 2, 'thread', 'provider-turn.updated', ?)")(
        thread, JSON.stringify({ ordinal, ...(model && { model }), ...(size && { tokenUsage: { inputTokens: size, maxTokens: 1e6 } }) })),
    item: (thread, ordinal, type, payload = {}) =>
      insert("orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?)")(thread, turnId(thread, ordinal), type, ordinal * 1e6, JSON.stringify(payload)),
    counts: (id, name, value) => journal(id, name, { outcome: "done", value: toText(value) }),
    transcript: (id, lines, folder = "p") => {
      const file = join(projects, folder, `s/subagents/agent-${id}.jsonl`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"));
    },
  };
};
// The subagent `walk`, of Claude Code: two calls, then its context was compacted.
const walked = [usageLine(10, 0, 190), { type: "user" }, usageLine(5, 200, 395), { type: "system", subtype: "compact_boundary" }];

// The program `p`, its epic `e` and the epic's loop `l`, beside a loop nobody started under them.
const program = (t) => {
  const s = empty(t);
  const { run, step, turn } = s;
  run("p", "program", "x/m1");
  run("e", "epic", "x/m1", "p");
  run("l", "review-loop", "e/build/platform", "e");
  run("other", "review-loop", "y", "nobody");
  step("p", "milestone-1", "t1");
  step("l", "coder-1", "t2");
  step("l", "coder-2-again", "t3");
  step("other", "coder-1", "t4");
  // The planner's rounds share a thread, and the second took two turns: its first wrote again a context its cache lost.
  step("l", "code-1", "t5", 1);
  step("l", "reviewer-1", "t5", 2);
  turn("t1", 1, u("opus", 100, 60, 30, 5));
  turn("t2", 1, u("opus", 2000, 1500, 400, 50));
  turn("t3", 1, u("opus", 1000, 900, 0, 10, "partial"));
  turn("t3", 2, null);
  turn("t3", 3, { usageStatus: "unavailable" });
  turn("t3", 4, { ...u("opus", 10, 0, 0, 1), models: undefined });
  turn("t4", 1, u("opus", 9e9, 0, 0, 0));
  turn("t5", 1, u("opus", 1000, 0, 900, 10), 1000);
  turn("t5", 2, u("opus", 1200, 0, 1150, 5), 1200);
  turn("t5", 3, u("opus", 1300, 1200, 100, 5), 1300);
  return s;
};
// The same, whose coder had three subagents: one T3 started, with a thread of its own, one of Claude Code, in its
// transcript, and one of Codex that left nothing.
const helped = (t) => {
  const s = program(t);
  const { call, item, transcript } = s;
  call("c1", 1, 300, "sonnet");
  call("c1", 1, 700, "sonnet");
  item("c1", 1, "compaction");
  item("t2", 1, "subagent", { title: "tests | docs\n@private-title", childThreadId: "c1", driver: "claudeAgent" });
  item("t2", 1, "subagent", { title: "walk", childThreadId: "s1", driver: "claudeAgent", nativeItemRef: { nativeId: "a1" } });
  item("t2", 1, "subagent", { title: "codex", childThreadId: "s2", driver: "codex", nativeItemRef: { nativeId: "x" } });
  transcript("a1", walked);
  return s;
};
// The Codex child of `helper` started another.
const nest = ({ item, turn }) => {
  item("child", 1, "subagent", { title: "nested", childThreadId: "nested", driver: "codex" });
  turn("nested", 1, u("codex", 50, 0, 0, 5));
};
// A planner whose turn gives a ledger of what its subagents and its compaction took: `walk` and a child of T3's own.
const ledgered = (t) => {
  const s = empty(t);
  const { item, run, step, turn } = s;
  run("ledger", "program", "b");
  step("ledger", "planner-1", "planner");
  turn("planner", 1, { ...u("opus", 100, 0, 0, 0), hasSubagents: true, otherUsage: { inputTokens: 800, outputTokens: 3 } });
  item("planner", 1, "subagent", walk);
  item("planner", 1, "subagent", walk);
  item("planner", 1, "subagent", { ...helper, origin: "app_owned" });
  turn("child", 1, u("codex", 1000, 0, 0, 20));
  nest(s);
  return s;
};

test("a program's report counts the turns of its epic and of the epic's loop, by step and model, and none of a run nobody started under them", (t) => {
  const got = program(t).count("p");
  // Every round of the coder is one row; `input` is what no cache held.
  assert.deepEqual(got.rows.get("review-loop build/platform · coder\topus"), [200, 2400, 400, 0, 60, 2, 0]);
  assert.deepEqual(got.rows.get("program · milestone\topus"), [10, 60, 30, 0, 5, 1, 0]);
  assert.deepEqual(got.totals.get("opus"), [210, 2460, 430, 0, 65, 3, 0]);
  // Each turn of a shared thread is counted once, for its own step; `rewrite` is what a turn wrote beyond its growth.
  assert.deepEqual(got.rows.get("review-loop build/platform · code\topus (5m cache)"), [100, 0, 900, 0, 10, 1, 0]);
  assert.deepEqual(got.rows.get("review-loop build/platform · reviewer\topus (5m cache)"), [50, 1200, 1250, 950, 10, 2, 1]);
  assert.equal(got.missing, 3);
  // A turn whose count names no model is a row of its own.
  assert.deepEqual(got.rows.get("review-loop build/platform · coder\t—"), [10, 0, 0, 0, 1, 1, 0]);
});

test("the CLI counts from this server's database even when another instance shares HOME, and prints the report", (t) => {
  const { db, projects, count } = program(t);
  const text = markdown(count("p"), "t3 v0");
  const server = join(projects, "server");
  mkdirSync(join(server, "userdata"), { recursive: true });
  db.prepare("VACUUM INTO ?").run(join(server, "userdata/statev2.sqlite"));
  writeFileSync(join(projects, "t3"), "#!/bin/sh\necho 't3 v0'\n", { mode: 0o755 });
  symlinkSync(process.execPath, join(projects, "bun"));
  const env = { HOME: projects, T3CODE_HOME: server, PATH: projects };
  const cli = execFileSync(toolPath("usage.mjs"), ["p"], { cwd: projects, env, encoding: "utf8" });
  assert.ok(cli.includes(text));
  assert.match(text, /\| review-loop build\/platform · coder \| opus \| 200 \| 2k \| 400 \| 0 \| 60 \| 2 \|/);
  assert.match(text, /\| review-loop build\/platform · reviewer \| opus \(5m cache\) \| 50 \| 1k \| 1k \| 950 \(1\) \| 10 \| 2 \|/);
  assert.match(text, /Incomplete turns or sessions: 3\. t3 v0, `statev2\.sqlite`\./);
});

test("a run T3 does not know is refused", (t) => {
  assert.throws(() => program(t).count("none"), /no run none/);
});

test("a provider that reports no cache counters has read and written none: all its input is uncached", (t) => {
  const { count, run, step, turn } = empty(t);
  run("n", "review-loop", "z");
  step("n", "coder-1", "t6");
  turn("t6", 1, { models: ["gpt"], inputTokens: 10, outputTokens: 2, usageStatus: "complete" });
  assert.deepEqual(count("n").totals.get("gpt"), [10, 0, 0, 0, 2, 0, 0]);
});

test("a session has the size of its context at its first call and at its peak, a shared thread by the step whose turn it is, and its subagents follow it", (t) => {
  const { call, count, item } = helped(t);
  call("t5", 1, null);
  call("t5", 1, 500, "opus");
  call("t5", 1, 1000, "opus");
  call("t5", 2, 1100, "opus");
  call("t5", 3, 1300, "opus");
  item("t5", 3, "compaction");
  const sessions = count("p").contexts;
  const row = (label) => sessions.find((r) => r.label === label);
  // A shared thread's calls go to the step whose turn they are in; a session T3 no longer keeps has no size.
  assert.deepEqual(row("review-loop build/platform · code-1"), { label: "review-loop build/platform · code-1", model: "opus", start: 500, peak: 1000, window: 1e6, compactions: 0 });
  assert.deepEqual(row("review-loop build/platform · reviewer-1"), { label: "review-loop build/platform · reviewer-1", model: "opus", start: 1100, peak: 1300, window: 1e6, compactions: 1 });
  assert.equal(row("review-loop build/platform · coder-2-again").start, undefined);
  // Subagents follow their session.
  assert.deepEqual(
    sessions.map((r) => r.label).slice(1, 5),
    ["review-loop build/platform · coder-1", "↳ coder-1 #1", "↳ coder-1 #2", "↳ coder-1 #3"],
  );
  assert.deepEqual(row("↳ coder-1 #1"), { label: "↳ coder-1 #1", title: "tests | docs\n@private-title", model: "sonnet", start: 300, peak: 700, window: 1e6, compactions: 1 });
  assert.deepEqual(row("↳ coder-1 #2"), { label: "↳ coder-1 #2", title: "walk", model: "haiku", start: 200, peak: 600, window: undefined, compactions: 1 });
  assert.equal(row("↳ coder-1 #3").start, undefined);
  // A run nobody started under the program has no rows.
  assert.equal(sessions.length, 8);
  const table = contextMarkdown(sessions);
  assert.match(table, /\| review-loop build\/platform · reviewer-1 \| opus \| 1k \| 1k \/ 1\.00M \| 1 \|/);
  assert.match(table, /\| ↳ coder-1 #1 \| sonnet \| 300 \| 700 \/ 1\.00M \| 1 \|/);
  assert.match(table, /\| ↳ coder-1 #2 \| haiku \| 200 \| 600 \| 1 \|/);
  assert.match(table, /\| review-loop build\/platform · coder-2-again \| — \| — \| — \| 0 \|/);
});

test("the subagents of Claude Code count with the step of the program that started them, each call like a turn", (t) => {
  const { count, item, transcript } = helped(t);
  // The second call of `lost` wrote again the context its cache lost. A response of several blocks is a line per block,
  // counted once.
  transcript("a2", [call5m("m1", 10, 0, 1000, 7), call5m("m1", 10, 0, 1000, 7), call5m("m2", 10, 0, 1005, 3)]);
  item("t3", 1, "subagent", { title: "lost", driver: "claudeAgent", nativeItemRef: { nativeId: "a2" } });
  const withSubagents = count("p");
  // `walk` (round 1) and `lost` (round 2) are both the coder's; `walk`'s transcript has no response ids and no cache
  // lifetimes: its calls are counted each, under the 5-minute one.
  assert.deepEqual(withSubagents.rows.get("review-loop build/platform · coder ↳ subagents\thaiku (5m cache)"), [35, 200, 2590, 1000, 10, 0, 1]);
  assert.deepEqual(withSubagents.totals.get("haiku (5m cache)"), [35, 200, 2590, 1000, 10, 0, 1]);
  assert.match(markdown(withSubagents, "t3 v0"), /\| review-loop build\/platform · coder ↳ subagents \| haiku \(5m cache\) \| 35 \| 200 \| 3k \| 1k \(1\) \| 10 \| 0 \|/);
  assert.equal(withSubagents.missing, 5);
});

// Hints offered, shown and used in the program's loops, those of its stand work among them.
const hinted = (t) => {
  const s = helped(t);
  const { began, count, counts, journal, run } = s;
  assert.equal(count("p").til, "");
  run("stand", "review-loop", "p/e2e-write-1", "p");
  counts("other", "lessons-coder-1", offers);
  counts("e", "lessons-coder-1", offers);
  counts("l", "expire-hints", { expiredUnused: 999 });
  counts("l", "lessons-coder-1", { ...offers, confirmed: 1, reused: 1 });
  // The lookup can ask a person, and its step keeps the whole result as one text.
  journal("l", "hints-reviewer-1-again", toText({ outcome: "done", value: { shown: 2, invalidated: 0, hints: [{ action: "private instructions", files: ["private.txt"] }] } }));
  counts("l", "lessons-reviewer-1-again", { ...offers, confirmed: 1, withdrawn: 1 });
  counts("stand", "hints-coder-2-again-2", { shown: 1, invalidated: 2, hints: [] });
  began("l", "reviewer-1-again");
  began("stand", "coder-2-again-2");
  return s;
};

test("a program's TIL counts the hints of its epic's loops and of its own stand work, and only the counters are public", (t) => {
  const report = hinted(t).count("p");
  const { til } = report;
  assert.doesNotMatch(reportMarkdown(report, "t3"), /private-title|tests|walk|lost/);
  assert.match(reportMarkdown(report, "t3", { titles: true }), /tests .*docs @private-title/);
  assert.match(til, /^<details><summary>TIL · 1 reused in other runs · 3 shown<\/summary>/);
  assert.ok(til.includes("| Activity | Coder | Reviewer | Total |"));
  assert.ok(til.includes("| proposed | 3 | 3 | **6** |"));
  assert.ok(til.includes("| accepted | 2 | 2 | **4** |"));
  assert.ok(til.includes("| rejected | 1 | 1 | **2** |"));
  assert.ok(til.includes("| shown | 1 | 2 | **3** |"));
  assert.ok(til.includes("| confirmed | 1 | 1 | **2** |"));
  assert.ok(til.includes("| reused | 1 | 0 | **1** |"));
  assert.ok(til.includes("| withdrawn | 0 | 1 | **1** |"));
  assert.ok(til.includes("| invalidated | 2 | 0 | **2** |"));
  assert.doesNotMatch(til, /private|999|partial/);
});

test("the report reads what the steps of a loop store, whether or not one can ask a person", async (t) => {
  const { began, count, journal } = program(t);
  const said = new Map();
  const { ask, step: own } = T3;
  t.after(() => Object.assign(T3, { ask, step: own }));
  const keep = (name, _, body) => Effect.tap(body, (value) => Effect.sync(() => said.set(name, value)));
  T3.step = Object.assign(keep, { try: (name, options, body) => Effect.map(body, (value) => { said.set(name, { outcome: "done", value }); return { outcome: "done", value }; }) });
  for (const asks of [true, false])
    await step.try(`hints-coder-${asks ? 1 : 2}`, { returns: Schema.Struct({ shown: Schema.Number, invalidated: Schema.Number }), asks }, Effect.succeed({ shown: 1, invalidated: 0 })).run();
  for (const [name, value] of said) journal("l", name, value);
  began("l", "coder-2");
  assert.match(count("p").til, /TIL · 0 reused in other runs · 2 shown<\/summary>/);
});

test("a failed, missing or malformed result makes the TIL partial and stays private", (t) => {
  const { count, counts, journal } = hinted(t);
  journal("stand", "lessons-coder-2-again-2", { outcome: "failed", reason: "private error" });
  journal("stand", "hints-reviewer-2", null, "failed");
  counts("l", "lessons-coder-2", { ...offers, accepted: "private" });
  const partial = count("p").til;
  assert.match(partial, /1 reused in other runs · 3 shown · partial/);
  assert.match(partial, /missing or failed results: 3/);
  assert.doesNotMatch(partial, /private/);
});

test("a Codex child referenced more than once, also by another step of its thread, counts its own turns once, even after its call events expired", (t) => {
  const s = empty(t);
  const { call, count, item, run, step, turn } = s;
  run("feature", "epic", "a");
  run("separate", "review-loop", "feature/build/api", "feature");
  run("repeated", "review-loop", "feature/build-more-1/api", "feature");
  step("separate", "coder-1", "root");
  step("repeated", "coder-1", "root");
  turn("root", 1, { ...u("codex", 100, 0, 0, 10), usageScope: "main_agent", hasSubagents: true });
  item("root", 1, "subagent", helper);
  item("root", 1, "subagent", helper);
  turn("child", 1, u("codex", 1000, 0, 0, 20));
  call("child", 1, 300, "codex");
  const separate = count("feature");
  assert.equal(separate.missing, 0);
  assert.equal(separate.totals.get("codex")[0], 1100);
  assert.ok(markdown(separate, "t3").includes("| **total** | codex | 1100 |"));
  assert.equal(separate.contexts.length, 2);
  assert.equal(separate.contexts[1].start, 300);
  assert.equal(separate.rows.get("review-loop build/api · coder ↳ subagents\tcodex")[0], 1000);
  nest(s);
  step("separate", "reviewer-1", "root", 2);
  turn("root", 2, u("codex", 200, 0, 0, 1));
  item("root", 2, "subagent", helper);
  const nested = count("feature");
  assert.equal(nested.totals.get("codex")[0], 1350);
  assert.equal(nested.contexts.length, 4);
  assert.equal(nested.contexts[2].label, "↳ coder-1 #1.1");
  assert.equal(nested.missing, 0);
});

test("of Claude's ledger, which can hold the native calls and the compaction, only the remainder stays outside the model totals, and a child of T3 has its own cost", (t) => {
  const { count, transcript } = ledgered(t);
  transcript("a1", walked);
  const ledger = count("ledger");
  assert.equal(ledger.missing, 0);
  assert.deepEqual(ledger.extra, { input: 0, output: 3 });
  assert.deepEqual(ledger.totals.get("haiku (5m cache)"), [15, 200, 585, 0, 0, 0, 0]);
  assert.equal(ledger.totals.get("codex")[0], 1050);
  assert.match(markdown(ledger, "t3"), /0 input tokens .* and 3 output tokens/);
});

test("a projected count and the transcript of the same work coexist, and the transcript still gives the context when T3's events have expired", (t) => {
  const { count, item, run, step, transcript, turn } = empty(t);
  transcript("a1", walked);
  run("both", "review-loop", "d");
  step("both", "coder-1", "both");
  turn("both", 1, u("opus", 500, 0, 0, 2));
  item("both", 1, "subagent", { ...walk, childThreadId: "projected" });
  turn("projected", 1, u("haiku", 800, 200, 585, 0));
  const both = count("both");
  assert.equal(both.contexts[1].start, 200);
  assert.equal(both.totals.size, 2);
  assert.equal(both.totals.get("haiku")[0], 15);
});

test("a report reads only its own transcripts, even among unrelated projects", (t) => {
  const { count, item, run, step, transcript, turn } = empty(t);
  run("none", "review-loop", "none");
  run("many", "review-loop", "many");
  step("many", "coder-1", "many");
  turn("many", 1, u("opus", 10, 0, 0, 1));
  for (let i = 0; i < 1000; i++) {
    const nativeId = "child-" + i;
    transcript(nativeId, [usageLine(1, 0, 0)], "project-" + i);
    if (i < 32) item("many", 1, "subagent", { driver: "claudeAgent", nativeItemRef: { nativeId } });
  }
  const scansOfProjects = mock.method(fs, "globSync");
  const reads = mock.method(fs, "readFileSync");
  syncBuiltinESMExports();
  try {
    count("none");
    assert.equal(scansOfProjects.mock.callCount(), 0);
    assert.equal(count("many").totals.get("haiku (5m cache)")[0], 32);
    assert.equal(reads.mock.callCount(), 32);
    assert.equal(scansOfProjects.mock.callCount(), 1);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("once the transcripts are gone, the remainder of the ledger is whole again and its report partial", (t) => {
  const expired = ledgered(t).count("ledger");
  assert.equal(expired.missing, 1);
  assert.deepEqual(expired.extra, { input: 800, output: 3 });
  assert.match(markdown(expired, "t3"), /Tokens · partial/);
});

test("a child a turn declares without a link, a linked child without its own usage and a step without a turn are each missing", (t) => {
  const { call, count, item, run, step, turn } = empty(t);
  run("lost", "review-loop", "c");
  step("lost", "coder-1", "lost");
  step("lost", "reviewer-1", "absent");
  turn("lost", 1, { ...u("codex", 100, 0, 0, 1), hasSubagents: true });
  assert.equal(count("lost").missing, 2);
  item("lost", 1, "subagent", { ...helper, childThreadId: "unavailable" });
  call("unavailable", 1, 1000, "codex");
  assert.equal(count("lost").missing, 2);
  step("lost", "summary", null);
  assert.equal(count("lost").missing, 3);
});

test("a retried step counts its original launch too, found by the message T3 indexed for it", (t) => {
  const { count, db, run, step, turn } = empty(t);
  const retried = () => count("retry");
  run("retry", "review-loop", "retry");
  step("retry", "coder-1", "second");
  db.exec("UPDATE workflow_steps SET attempts = 2 WHERE run_id = 'retry'");
  turn("first", 1, u("codex", 1000, 0, 0, 10));
  turn("second", 1, u("codex", 200, 0, 0, 10));
  assert.match(markdown(retried(), "t3"), /Tokens · partial/);
  // SHA-256 of retry/coder-1/0, the key T3 gives the first turn.
  const original = "workflow:7919cc8b93b74ba3b69471f66c0a502eea7462ffce9616a0d7e22a476c8716be";
  db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, 'first', 'run:thread:first:ordinal:1')").run(original);
  assert.deepEqual(retried().totals.get("codex"), [1200, 0, 0, 0, 20, 2, 0]);
  assert.equal(retried().missing, 0);
  // A failed start leaves the same link. A successful retry can continue that very thread.
  db.exec("UPDATE workflow_steps SET thread_id = 'first', turn_id = 'run:thread:first:ordinal:1' WHERE run_id = 'retry'");
  assert.equal(retried().totals.get("codex")[0], 1000);
  assert.equal(retried().missing, 1);
  turn("first", 2, u("codex", 200, 0, 0, 10));
  db.exec("UPDATE workflow_steps SET turn_id = 'run:thread:first:ordinal:2' WHERE run_id = 'retry'");
  assert.deepEqual(retried().totals.get("codex"), [1200, 0, 0, 0, 20, 2, 0]);
  assert.equal(retried().missing, 0);
  // A later turn cannot fill a gap left by a missing start.
  db.exec("DELETE FROM orchestration_v2_projection_provider_turns WHERE thread_id = 'first' AND ordinal = 1");
  assert.equal(retried().missing, 1);
  // A fresh thread can survive the loss of the original message.
  db.exec("DELETE FROM orchestration_v2_projection_messages");
  turn(original, 1, u("codex", 1000, 0, 0, 10));
  assert.deepEqual(retried().totals.get("codex"), [1200, 0, 0, 0, 20, 2, 0]);
  assert.equal(retried().missing, 0);
});

test("a report visits the input of an unrelated run once, however many runs it holds, and its own not at all", (t) => {
  const { count, db, run } = program(t);
  run("retry", "review-loop", "retry");
  let scans = 0;
  db.function("observe", (input) => { scans++; return input; });
  db.exec(`CREATE TEMP VIEW workflow_runs AS
    SELECT rowid, run_id, workflow, idempotency_key,
      CASE WHEN run_id = 'retry' THEN observe(input_json) ELSE input_json END AS input_json
    FROM main.workflow_runs`);
  count("retry");
  assert.equal(scans, 0);
  count("p");
  assert.equal(scans, 1);
});

test("the report keeps the version of T3 and leaves out a credential that T3 printed beside it", (t) => {
  const { db, projects } = program(t);
  const file = join(projects, "state.sqlite");
  db.prepare("VACUUM INTO ?").run(file);
  writeFileSync(join(projects, "t3"), '#!/bin/sh\necho "t3 v0 $NPM_TOKEN"\n', {mode:0o755});
  symlinkSync(process.execPath, join(projects, "bun"));
  const env = {HOME: projects, PATH: projects, NPM_TOKEN: "synthetic-version"};
  const cli = execFileSync(toolPath("usage.mjs"), ["p", file], {cwd:projects, env, encoding:"utf8"});
  assert.match(cli, /t3 v0/);
  assert.equal(cli.includes(env.NPM_TOKEN), false);
});

test("what T3 prints beside its version shows no credential, whether it works or fails", (t) => {
  const { db, projects } = program(t);
  const file = join(projects, "state.sqlite");
  db.prepare("VACUUM INTO ?").run(file);
  symlinkSync(process.execPath, join(projects, "bun"));
  for (const [code, says] of [[0, 'echo "t3 v0"; echo "disk full $NPM_TOKEN" >&2'], [1, 'echo "t3 v0"; echo "disk full $NPM_TOKEN" >&2'], [1, 'echo "disk full $NPM_TOKEN"']]) {
    writeFileSync(join(projects, "t3"), `#!/bin/sh\n${says}\nexit ${code}\n`, { mode: 0o755 });
    const { status, stderr } = spawnSync(toolPath("usage.mjs"), ["p", file],
      { cwd: projects, env: { HOME: projects, PATH: projects, NPM_TOKEN: "synthetic-version" }, encoding: "utf8" });
    assert.equal(status, code);
    assert.doesNotMatch(stderr, /synthetic/);
    if (code) assert.match(stderr, /disk full \[secret\]/);
  }
});
