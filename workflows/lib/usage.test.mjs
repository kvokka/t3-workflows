// The counting of lib/usage.mjs on a database of its own: `node lib/usage.test.mjs`.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { markdown, usage } from "./usage.mjs";

const db = new DatabaseSync(":memory:");
db.exec(`CREATE TABLE workflow_runs (run_id TEXT, workflow TEXT, idempotency_key TEXT, input_json TEXT);
  CREATE TABLE workflow_steps (run_id TEXT, name TEXT, kind TEXT, thread_id TEXT, turn_id TEXT);
  CREATE TABLE orchestration_v2_projection_provider_turns (thread_id TEXT, ordinal INTEGER, started_at TEXT, payload_json TEXT);`);
const run = (id, workflow, key, parent) =>
  db.prepare("INSERT INTO workflow_runs VALUES (?, ?, ?, ?)").run(id, workflow, key, JSON.stringify(parent ? { parent: { runId: parent } } : {}));
// A step starts turn `ordinal` of its thread; `context` is the size of the context at a turn's last call.
const step = (runId, name, thread, ordinal = 1) =>
  db.prepare("INSERT INTO workflow_steps VALUES (?, ?, 'agent', ?, ?)").run(runId, name, thread, `run:thread:${thread}:ordinal:${ordinal}`);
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

// A program run starts an epic, the epic a loop; a run nobody started under them is not counted.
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
step("l", "lessons-1", "t5", 2);
turn("t1", 1, u("opus", 100, 60, 30, 5));
turn("t2", 1, u("opus", 2000, 1500, 400, 50));
turn("t3", 1, u("opus", 1000, 900, 0, 10, "partial"));
turn("t3", 2, null);
turn("t4", 1, u("opus", 9e9, 0, 0, 0));
turn("t5", 1, u("opus", 1000, 0, 900, 10), 1000);
turn("t5", 2, u("opus", 1200, 0, 1150, 5), 1200);
turn("t5", 3, u("opus", 1300, 1200, 100, 5), 1300);

const got = usage(db, "p");
// Every round of the coder is one row; `input` is what no cache held.
assert.deepEqual(got.rows.get("review-loop build/root · coder\topus"), [200, 2400, 400, 0, 60, 2, 0]);
assert.deepEqual(got.rows.get("program · milestone\topus"), [10, 60, 30, 0, 5, 1, 0]);
assert.deepEqual(got.totals.get("opus"), [210, 2460, 430, 0, 65, 3, 0]);
// Each turn of a shared thread is counted once, for its own step; `rewrite` is what a turn wrote beyond its growth.
assert.deepEqual(got.rows.get("review-loop build/root · code\topus (5m cache)"), [100, 0, 900, 0, 10, 1, 0]);
assert.deepEqual(got.rows.get("review-loop build/root · lessons\topus (5m cache)"), [50, 1200, 1250, 950, 10, 2, 1]);
assert.equal(got.missing, 2);
const text = markdown(got, "t3 v0");
assert.match(text, /\| review-loop build\/root · coder \| opus \| 200 \| 2k \| 400 \| 0 \| 60 \| 2 \|/);
assert.match(text, /\| review-loop build\/root · lessons \| opus \(5m cache\) \| 50 \| 1k \| 1k \| 950 \(1\) \| 10 \| 2 \|/);
assert.match(text, /2 turns have no full count\. t3 v0, `statev2\.sqlite`\./);
assert.throws(() => usage(db, "none"), /no run none/);
console.log("ok");
