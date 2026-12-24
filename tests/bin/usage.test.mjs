// The counting of lib/usage.mjs on a database of its own: `node lib/usage.test.mjs`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mock, test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { toText } from "../../workflows/src/engine/step.mjs";
import { contextMarkdown, markdown, reportMarkdown, usage } from "../../workflows/bin/usage.mjs";

const projects = mkdtempSync(join(tmpdir(), "usage-"));
const db = new DatabaseSync(":memory:");
db.exec(`CREATE TABLE workflow_runs (run_id TEXT, workflow TEXT, idempotency_key TEXT, input_json TEXT);
  CREATE TABLE workflow_steps (run_id TEXT, name TEXT, kind TEXT, thread_id TEXT, turn_id TEXT, attempts INTEGER DEFAULT 1, status TEXT, result_json TEXT, PRIMARY KEY (run_id, name));
  CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT);
  CREATE TABLE orchestration_v2_projection_provider_turns (thread_id TEXT, ordinal INTEGER, started_at TEXT, payload_json TEXT);
  CREATE TABLE orchestration_events (sequence INTEGER PRIMARY KEY, stream_id TEXT, application_event_version INTEGER, aggregate_kind TEXT, event_type TEXT, payload_json TEXT);
  CREATE TABLE orchestration_v2_projection_turn_items (thread_id TEXT, run_id TEXT, type TEXT, ordinal INTEGER, payload_json TEXT);`);
const run = (id, workflow, key, parent = null) => db.prepare("INSERT INTO workflow_runs VALUES (?, ?, ?, ?)").run(id, workflow, key, JSON.stringify(parent ? { waited: { run: parent, tag: "m1" } } : {}));
// A step starts turn `ordinal` of its thread; `context` is the size of the context at a turn's last call.
const step = (runId, name, thread, ordinal = 1) =>
  db.prepare("INSERT INTO workflow_steps (run_id, name, kind, thread_id, turn_id) VALUES (?, ?, 'agent', ?, ?)").run(runId, name, thread, `run:thread:${thread}:ordinal:${ordinal}`);
const turn = (thread, ordinal, u, context) =>
  db
    .prepare("INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?)")
    .run(thread, ordinal, `2026-01-01T00:00:0${ordinal}Z`, JSON.stringify({
      ...(u && { turnTokenUsage: u }),
      ...(context && { tokenUsage: { inputTokens: context, promptCacheTtlMs: 300000 } }),
    }));
const u = (model, input, cached, created, output, status = "complete") => ({
  models: [model],
  inputTokens: input,
  cachedInputTokens: cached,
  cacheCreationTokens: created,
  outputTokens: output,
  reasoningTokens: 1,
  usageStatus: status,
});
// Each call leaves the size of the context; the first record of a turn, before its first call, has none.
const call = (thread, ordinal, size, model) =>
  db
    .prepare("INSERT INTO orchestration_events (stream_id, application_event_version, aggregate_kind, event_type, payload_json) VALUES (?, 2, 'thread', 'provider-turn.updated', ?)")
    .run(thread, JSON.stringify({ ordinal, ...(model && { model }), ...(size && { tokenUsage: { inputTokens: size, maxTokens: 1e6 } }) }));
const item = (thread, ordinal, type, payload = {}) =>
  db.prepare("INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?)").run(thread, `run:thread:${thread}:ordinal:${ordinal}`, type, ordinal * 1e6, JSON.stringify(payload));
const usageLine = (input, read, write) => ({ message: { model: "haiku", usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: 0 } } });
const call5m = (id, input, read, write, output) => ({
  message: { id, model: "haiku", usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: output, cache_creation: { ephemeral_5m_input_tokens: write } } },
});
const journal = (id, name, result, status = "completed") =>
  db.prepare("INSERT INTO workflow_steps (run_id, name, kind, status, result_json) VALUES (?, ?, 'step', ?, ?)")
    .run(id, name, status, JSON.stringify(result));
const counts = (id, name, value) => journal(id, name, { outcome: "done", value: toText(value) });
const offers = { proposed: 3, accepted: 2, rejected: 1, confirmed: 0, reused: 0, withdrawn: 0 };
const helper = { title: "helper", childThreadId: "child", driver: "codex", origin: "provider_native" };
const walk = { title: "walk", driver: "claudeAgent", origin: "provider_native", nativeItemRef: { nativeId: "a1" } };
const retried = () => usage(db, "retry", projects);
let got;

test("a program's report counts the turns of its epic and of the epic's loop, by step and model, and none of a run nobody started under them", () => {
  run("p", "program", "x/m1");
  run("e", "epic", "x/m1", "p");
  run("l", "review-loop", "e/build/root", "e");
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

  got = usage(db, "p");
  // Every round of the coder is one row; `input` is what no cache held.
  assert.deepEqual(got.rows.get("review-loop build/root · coder\topus"), [200, 2400, 400, 0, 60, 2, 0]);
  assert.deepEqual(got.rows.get("program · milestone\topus"), [10, 60, 30, 0, 5, 1, 0]);
  assert.deepEqual(got.totals.get("opus"), [210, 2460, 430, 0, 65, 3, 0]);
  // Each turn of a shared thread is counted once, for its own step; `rewrite` is what a turn wrote beyond its growth.
  assert.deepEqual(got.rows.get("review-loop build/root · code\topus (5m cache)"), [100, 0, 900, 0, 10, 1, 0]);
  assert.deepEqual(got.rows.get("review-loop build/root · reviewer\topus (5m cache)"), [50, 1200, 1250, 950, 10, 2, 1]);
  assert.equal(got.missing, 3);
  // A turn whose count names no model is a row of its own.
  assert.deepEqual(got.rows.get("review-loop build/root · coder\t—"), [10, 0, 0, 0, 1, 1, 0]);
});

test("the CLI counts from this server's database even when another instance shares HOME, and prints the report above", () => {
  const text = markdown(got, "t3 v0");
  const server = join(projects, "server");
  mkdirSync(join(server, "userdata"), { recursive: true });
  db.prepare("VACUUM INTO ?").run(join(server, "userdata/statev2.sqlite"));
  writeFileSync(join(projects, "t3"), "#!/bin/sh\necho 't3 v0'\n", { mode: 0o755 });
  const env = { HOME: projects, T3CODE_HOME: server, PATH: projects };
  const cli = execFileSync(process.execPath, [join(import.meta.dirname, "../../workflows/bin/usage.mjs"), "p"], { cwd: projects, env, encoding: "utf8" });
  assert.ok(cli.includes(text));
  assert.match(text, /\| review-loop build\/root · coder \| opus \| 200 \| 2k \| 400 \| 0 \| 60 \| 2 \|/);
  assert.match(text, /\| review-loop build\/root · reviewer \| opus \(5m cache\) \| 50 \| 1k \| 1k \| 950 \(1\) \| 10 \| 2 \|/);
  assert.match(text, /Incomplete turns or sessions: 3\. t3 v0, `statev2\.sqlite`\./);
});

test("a run T3 does not know is refused", () => {
  assert.throws(() => usage(db, "none"), /no run none/);
});

test("a provider that reports no cache counters has read and written none: all its input is uncached", () => {
  run("n", "review-loop", "z");
  step("n", "coder-1", "t6");
  turn("t6", 1, { models: ["gpt"], inputTokens: 10, outputTokens: 2, usageStatus: "complete" });
  assert.deepEqual(usage(db, "n").totals.get("gpt"), [10, 0, 0, 0, 2, 0, 0]);
});

test("a session has the size of its context at its first call and at its peak, a shared thread by the step whose turn it is, and its subagents follow it", () => {
  call("t5", 1, null);
  call("t5", 1, 500, "opus");
  call("t5", 1, 1000, "opus");
  call("t5", 2, 1100, "opus");
  call("t5", 3, 1300, "opus");
  item("t5", 3, "compaction");
  // The coder's subagents: one T3 started, with a thread of its own, and one of Claude Code, in its transcript.
  call("c1", 1, 300, "sonnet");
  call("c1", 1, 700, "sonnet");
  item("c1", 1, "compaction");
  item("t2", 1, "subagent", { title: "tests | docs\n@private-title", childThreadId: "c1", driver: "claudeAgent" });
  item("t2", 1, "subagent", { title: "walk", childThreadId: "s1", driver: "claudeAgent", nativeItemRef: { nativeId: "a1" } });
  item("t2", 1, "subagent", { title: "codex", childThreadId: "s2", driver: "codex", nativeItemRef: { nativeId: "x" } });
  mkdirSync(join(projects, "p/s/subagents"), { recursive: true });
  writeFileSync(
    join(projects, "p/s/subagents/agent-a1.jsonl"),
    [usageLine(10, 0, 190), { type: "user" }, usageLine(5, 200, 395), { type: "system", subtype: "compact_boundary" }].map((l) => JSON.stringify(l)).join("\n"),
  );
  const sessions = usage(db, "p", projects).contexts;
  const row = (label) => sessions.find((r) => r.label === label);
  // A shared thread's calls go to the step whose turn they are in; a session T3 no longer keeps has no size.
  assert.deepEqual(row("review-loop build/root · code-1"), { label: "review-loop build/root · code-1", model: "opus", start: 500, peak: 1000, window: 1e6, compactions: 0 });
  assert.deepEqual(row("review-loop build/root · reviewer-1"), { label: "review-loop build/root · reviewer-1", model: "opus", start: 1100, peak: 1300, window: 1e6, compactions: 1 });
  assert.equal(row("review-loop build/root · coder-2-again").start, undefined);
  // Subagents follow their session.
  assert.deepEqual(
    sessions.map((r) => r.label).slice(1, 5),
    ["review-loop build/root · coder-1", "↳ coder-1 #1", "↳ coder-1 #2", "↳ coder-1 #3"],
  );
  assert.deepEqual(row("↳ coder-1 #1"), { label: "↳ coder-1 #1", title: "tests | docs\n@private-title", model: "sonnet", start: 300, peak: 700, window: 1e6, compactions: 1 });
  assert.deepEqual(row("↳ coder-1 #2"), { label: "↳ coder-1 #2", title: "walk", model: "haiku", start: 200, peak: 600, window: undefined, compactions: 1 });
  assert.equal(row("↳ coder-1 #3").start, undefined);
  // A run nobody started under the program has no rows.
  assert.equal(sessions.length, 8);
  const table = contextMarkdown(sessions);
  assert.match(table, /\| review-loop build\/root · reviewer-1 \| opus \| 1k \| 1k \/ 1\.00M \| 1 \|/);
  assert.match(table, /\| ↳ coder-1 #1 \| sonnet \| 300 \| 700 \/ 1\.00M \| 1 \|/);
  assert.match(table, /\| ↳ coder-1 #2 \| haiku \| 200 \| 600 \| 1 \|/);
  assert.match(table, /\| review-loop build\/root · coder-2-again \| — \| — \| — \| 0 \|/);
});

test("the subagents of Claude Code count with the step of that program that started them", () => {
  // The subagents of Claude Code count with the step that started them, each call like a turn: the second of `lost`
  // wrote again the context its cache lost. A response of several blocks is a line per block, counted once.
  writeFileSync(
    join(projects, "p/s/subagents/agent-a2.jsonl"),
    [call5m("m1", 10, 0, 1000, 7), call5m("m1", 10, 0, 1000, 7), call5m("m2", 10, 0, 1005, 3)].map((l) => JSON.stringify(l)).join("\n"),
  );
  item("t3", 1, "subagent", { title: "lost", driver: "claudeAgent", nativeItemRef: { nativeId: "a2" } });
  const withSubagents = usage(db, "p", projects);
  // `walk` (round 1) and `lost` (round 2) are both the coder's; `walk`'s transcript has no response ids and no cache
  // lifetimes: its calls are counted each, under the 5-minute one.
  assert.deepEqual(withSubagents.rows.get("review-loop build/root · coder ↳ subagents\thaiku (5m cache)"), [35, 200, 2590, 1000, 10, 0, 1]);
  assert.deepEqual(withSubagents.totals.get("haiku (5m cache)"), [35, 200, 2590, 1000, 10, 0, 1]);
  assert.match(markdown(withSubagents, "t3 v0"), /\| review-loop build\/root · coder ↳ subagents \| haiku \(5m cache\) \| 35 \| 200 \| 3k \| 1k \(1\) \| 10 \| 0 \|/);
  assert.equal(withSubagents.missing, 5);
});

test("a program's TIL counts the hints and lessons of its epic's loops and of its own stand work, and only the counters are public", () => {
  assert.equal(usage(db, "p", projects).til, "");
  run("stand", "review-loop", "p/e2e-write-1", "p");
  counts("other", "lessons-coder-1", offers);
  counts("e", "lessons-coder-1", offers);
  counts("l", "expire-hints", { expiredUnused: 999 });
  counts("l", "lessons-coder-1", { ...offers, confirmed: 1, reused: 1 });
  counts("l", "hints-reviewer-1-again", { shown: 2, invalidated: 0, hints: [{ action: "private instructions", files: ["private.txt"] }] });
  counts("l", "lessons-reviewer-1-again", { ...offers, confirmed: 1, withdrawn: 1 });
  counts("stand", "hints-coder-2-again-2", { shown: 1, invalidated: 2, hints: [] });
  const report = usage(db, "p", projects);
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

test("a failed, missing or malformed result makes that TIL partial and stays private", () => {
  journal("stand", "lessons-coder-2-again-2", { outcome: "failed", reason: "private error" });
  journal("stand", "hints-reviewer-2", null, "failed");
  counts("l", "lessons-coder-2", { ...offers, accepted: "private" });
  const partial = usage(db, "p", projects).til;
  assert.match(partial, /1 reused in other runs · 3 shown · partial/);
  assert.match(partial, /missing or failed results: 3/);
  assert.doesNotMatch(partial, /private/);
});

test("a Codex child referenced more than once, also by another step of its thread, counts its own turns once, even after its call events expired", () => {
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
  const separate = usage(db, "feature", projects);
  assert.equal(separate.missing, 0);
  assert.equal(separate.totals.get("codex")[0], 1100);
  assert.ok(markdown(separate, "t3").includes("| **total** | codex | 1100 |"));
  assert.equal(separate.contexts.length, 2);
  assert.equal(separate.contexts[1].start, 300);
  assert.equal(separate.rows.get("review-loop build/api · coder ↳ subagents\tcodex")[0], 1000);
  item("child", 1, "subagent", { title: "nested", childThreadId: "nested", driver: "codex" });
  turn("nested", 1, u("codex", 50, 0, 0, 5));
  step("separate", "reviewer-1", "root", 2);
  turn("root", 2, u("codex", 200, 0, 0, 1));
  item("root", 2, "subagent", helper);
  const nested = usage(db, "feature", projects);
  assert.equal(nested.totals.get("codex")[0], 1350);
  assert.equal(nested.contexts.length, 4);
  assert.equal(nested.contexts[2].label, "↳ coder-1 #1.1");
  assert.equal(nested.missing, 0);
});

test("of Claude's ledger, which can hold the native calls and the compaction, only the remainder stays outside the model totals, and a child of T3 has its own cost", () => {
  run("ledger", "program", "b");
  step("ledger", "planner-1", "planner");
  turn("planner", 1, { ...u("opus", 100, 0, 0, 0), hasSubagents: true, otherUsage: { inputTokens: 800, outputTokens: 3 } });
  item("planner", 1, "subagent", walk);
  item("planner", 1, "subagent", walk);
  item("planner", 1, "subagent", { ...helper, origin: "app_owned" });
  const ledger = usage(db, "ledger", projects);
  assert.equal(ledger.missing, 0);
  assert.deepEqual(ledger.extra, { input: 0, output: 3 });
  assert.deepEqual(ledger.totals.get("haiku (5m cache)"), [15, 200, 585, 0, 0, 0, 0]);
  assert.equal(ledger.totals.get("codex")[0], 1050);
  assert.match(markdown(ledger, "t3"), /0 input tokens .* and 3 output tokens/);
});

test("a projected count and the transcript of the same work coexist, and the transcript still gives the context when T3's events have expired", () => {
  run("both", "review-loop", "d");
  step("both", "coder-1", "both");
  turn("both", 1, u("opus", 500, 0, 0, 2));
  item("both", 1, "subagent", { ...walk, childThreadId: "projected" });
  turn("projected", 1, u("haiku", 800, 200, 585, 0));
  const both = usage(db, "both", projects);
  assert.equal(both.contexts[1].start, 200);
  assert.equal(both.totals.size, 2);
  assert.equal(both.totals.get("haiku")[0], 15);
});

test("a report reads only its own transcripts, even among unrelated projects", () => {
  run("many", "review-loop", "many");
  step("many", "coder-1", "many");
  turn("many", 1, u("opus", 10, 0, 0, 1));
  for (let i = 0; i < 1000; i++) {
    const folder = join(projects, "project-" + i, "s/subagents");
    mkdirSync(folder, { recursive: true });
    const nativeId = "child-" + i;
    writeFileSync(join(folder, `agent-${nativeId}.jsonl`), JSON.stringify(usageLine(1, 0, 0)));
    if (i < 32) item("many", 1, "subagent", { driver: "claudeAgent", nativeItemRef: { nativeId } });
  }
  const scansOfProjects = mock.method(fs, "globSync");
  const reads = mock.method(fs, "readFileSync");
  syncBuiltinESMExports();
  try {
    usage(db, "n", projects);
    assert.equal(scansOfProjects.mock.callCount(), 0);
    assert.equal(usage(db, "many", projects).totals.get("haiku (5m cache)")[0], 32);
    assert.equal(reads.mock.callCount(), 32);
    assert.equal(scansOfProjects.mock.callCount(), 1);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("once the transcripts are gone, the remainder of the ledger above is whole again and its report partial", () => {
  rmSync(projects, { recursive: true });
  const expired = usage(db, "ledger", projects);
  assert.equal(expired.missing, 1);
  assert.deepEqual(expired.extra, { input: 800, output: 3 });
  assert.match(markdown(expired, "t3"), /Tokens · partial/);
});

test("a child a turn declares without a link, a linked child without its own usage and a step without a turn are each missing", () => {
  run("lost", "review-loop", "c");
  step("lost", "coder-1", "lost");
  step("lost", "reviewer-1", "absent");
  turn("lost", 1, { ...u("codex", 100, 0, 0, 1), hasSubagents: true });
  assert.equal(usage(db, "lost", projects).missing, 2);
  item("lost", 1, "subagent", { ...helper, childThreadId: "unavailable" });
  call("unavailable", 1, 1000, "codex");
  assert.equal(usage(db, "lost", projects).missing, 2);
  step("lost", "summary", null);
  assert.equal(usage(db, "lost", projects).missing, 3);
});

test("a retried step counts its original launch too, found by the message T3 indexed for it", () => {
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

test("a report visits the input of an unrelated run once, however many runs it holds, and its own not at all", () => {
  let scans = 0;
  db.function("observe", (input) => { scans++; return input; });
  db.exec(`CREATE TEMP VIEW workflow_runs AS
    SELECT rowid, run_id, workflow, idempotency_key,
      CASE WHEN run_id = 'retry' THEN observe(input_json) ELSE input_json END AS input_json
    FROM main.workflow_runs`);
  retried();
  assert.equal(scans, 0);
  usage(db, "p", projects);
  assert.equal(scans, 1);
});
