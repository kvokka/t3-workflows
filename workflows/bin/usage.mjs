#!/usr/bin/env -S bun --config=/dev/null --no-env-file
// The hint counts, tokens and context of a run and the runs it started, as Markdown tables.
//
//   bin/usage.mjs <runId> [--titles]
//
// A plain script, not imported by T3: a program runs it for its reports. It reads T3's own database, not an API, since
// T3 offers none for these counts: the footer names the T3 version it ran on, for when an update moves the tables.
// A run's children are those whose input names it as `parent`. A session's tokens are T3's count of each of its turns,
// with the size of its context at the turn's last call. Its context is T3's record of each call, kept for a day or two.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { t3Path } from "../src/engine/files.mjs";
import { plainKey } from "../src/engine/keys.mjs";
import { forPeople } from "../src/engine/secrets.mjs";
import { fromText } from "../src/engine/step.mjs";

const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const COLUMNS = ["input", "cache read", "cache write", "rewrite", "output", "reasoning"];
const ttl = (ms) => (ms >= 36e5 ? `${ms / 36e5}h` : `${ms / 6e4}m`);
// The number at the end of a step's turn_id or of an item's run_id is the turn of its thread.
const ordinal = (id) => Number(id?.match(/:ordinal:(\d+)$/)?.[1] ?? 0);
// T3 replaces the thread on the step when it retries. The opening message of each
// round keeps its own id (WorkflowAgentThreads.idOf), even on a continued thread.
const agentStarts = (db) => {
  const steps = db.prepare("SELECT name, attempts, thread_id, turn_id FROM workflow_steps WHERE run_id = ? AND kind = 'agent' ORDER BY rowid");
  const message = db.prepare("SELECT thread_id, run_id AS turn_id FROM orchestration_v2_projection_messages WHERE message_id = ?");
  return function* (id) {
    for (const step of steps.all(id)) {
      const { name, attempts } = step;
      for (let round = 0; round < attempts; round++) {
        const key = `${id}/${name}/${round}`;
        const messageId = "workflow:" + createHash("sha256").update(key).digest("hex");
        // The step only identifies the last round. A fresh thread also has
        // the id of its opening message, even if only its provider turns remain.
        const last = round === attempts - 1 ? step : undefined;
        const link = message.get(messageId) ?? last;
        const label = attempts > 1 ? `${name} (attempt ${round + 1})` : name;
        yield { name, label, attempts, thread: link?.thread_id ?? messageId, turn: link?.turn_id };
      }
    }
  };
};

// A provider turn is a count for the main agent. Claude's native children can have
// only a transcript. Read each once and use its calls for both tables.
const transcriptPaths = (projects) => {
  const paths = new Map();
  for (const file of globSync("*/*/subagents/agent-*.jsonl", { cwd: projects })) {
    const name = basename(file);
    if (!paths.has(name)) paths.set(name, join(projects, file));
  }
  return paths;
};
const transcript = (file) => {
  if (!file) return;
  const calls = new Map();
  let compactions = 0;
  let partial = false;
  try {
    for (const line of readFileSync(file, "utf8").trim().split("\n")) {
      const { message, subtype } = JSON.parse(line);
      if (subtype === "compact_boundary") compactions++;
      // A response of several blocks repeats its usage once per block.
      if (message?.usage) calls.set(message.id ?? calls.size, { model: message.model, ...message.usage });
    }
  } catch (error) {
    if (!(error instanceof SyntaxError || error.code === "ENOENT" || error.code === "EACCES")) throw error;
    partial = true;
  }
  const list = [...calls.values()];
  const promptCacheTtlMs = list.some((c) => c.cache_creation?.ephemeral_1h_input_tokens > 0) ? 36e5 : 3e5;
  const turns = list.map((c) => {
    const inputTokens = c.input_tokens + (c.cache_read_input_tokens ?? 0) + (c.cache_creation_input_tokens ?? 0);
    return {
      model: c.model,
      tokenUsage: { inputTokens, promptCacheTtlMs },
      turnTokenUsage: {
        usageStatus: Number.isFinite(inputTokens) && c.output_tokens != null ? "complete" : "partial",
        inputTokens: Number.isFinite(inputTokens) ? inputTokens : undefined,
        cachedInputTokens: c.cache_read_input_tokens,
        cacheCreationTokens: c.cache_creation_input_tokens,
        outputTokens: c.output_tokens,
        reasoningTokens: c.output_tokens_details?.thinking_tokens,
      },
    };
  });
  return { turns, compactions, partial };
};

// The run `runId` and every run under it, each with its label.
const tree = (db, runId) => {
  const workflow = db.prepare("SELECT workflow FROM workflow_runs WHERE run_id = ?").get(runId)?.workflow;
  const runs = [{ id: runId, workflow, label: workflow }];
  if (!workflow) throw new Error(`no run ${runId}`);
  if (workflow === "review-loop") return runs;
  // T3 has no index on parent.run. Scan it once, keeping only links between runs.
  const links = db.prepare(`SELECT run_id, workflow, idempotency_key, json_extract(input_json, '$.parent.run') AS parent
    FROM workflow_runs WHERE parent IS NOT NULL ORDER BY rowid`);
  const children = Map.groupBy(links.iterate(), (c) => c.parent);
  const seen = new Set([runId]);
  for (const run of runs) {
    if (run.workflow === "review-loop") continue;
    for (const c of children.get(run.id) ?? []) {
      if (seen.has(c.run_id)) continue;
      seen.add(c.run_id);
      // A loop's key is `<epic run>/<wave>/<repo>`: the part after its parent tells the loops of one epic apart.
      const tail = c.idempotency_key.startsWith(`${run.id}/`) ? ` ${plainKey(c.idempotency_key).slice(run.id.length + 1)}` : "";
      runs.push({ id: c.run_id, workflow: c.workflow, label: `${c.workflow}${tail}` });
    }
  }
  return runs;
};

// A child can have turn counts, context events, both or neither. Fill each
// missing source independently so an expired event never changes the tokens.
const sources = (db, projects) => {
  let paths;
  const turns = db.prepare("SELECT ordinal, payload_json FROM orchestration_v2_projection_provider_turns WHERE thread_id = ? ORDER BY ordinal, started_at");
  const calls = db.prepare(`SELECT json_extract(payload_json, '$.ordinal') AS turn, json_extract(payload_json, '$.model') AS model,
      json_extract(payload_json, '$.tokenUsage.inputTokens') AS size, json_extract(payload_json, '$.tokenUsage.maxTokens') AS window
    FROM orchestration_events
    WHERE stream_id = ? AND application_event_version = 2 AND aggregate_kind = 'thread' AND event_type = 'provider-turn.updated'
      AND json_extract(payload_json, '$.tokenUsage.inputTokens') IS NOT NULL
    ORDER BY sequence`);
  const items = db.prepare(`SELECT run_id, type, payload_json FROM orchestration_v2_projection_turn_items
    WHERE thread_id = ? AND type IN ('compaction', 'subagent') ORDER BY ordinal`);
  return (thread, transcriptId) => {
    let compactions = 0;
    let partial = false;
    const byId = new Map();
    for (const { ordinal, payload_json } of thread ? turns.all(thread) : []) {
      const turn = JSON.parse(payload_json);
      byId.set(turn.id ?? ordinal, { ...turn, ordinal });
    }
    let counts = [...byId.values()];
    let events = thread ? calls.all(thread) : [];
    const activity = thread ? items.all(thread) : [];
    const counted = counts.some((t) => t.turnTokenUsage?.inputTokens != null);
    if (transcriptId && (!counted || !events.length) && /^[\w-]+$/.test(transcriptId)) {
      paths ??= transcriptPaths(projects);
      const log = transcript(paths.get(`agent-${transcriptId}.jsonl`));
      if (log?.turns.length) {
        if (!counted) counts = log.turns;
        if (!events.length) {
          events = log.turns.map((t) => ({ model: t.model, size: t.tokenUsage.inputTokens })).filter((c) => Number.isFinite(c.size));
          if (!activity.some((i) => i.type === "compaction")) compactions = log.compactions;
        }
        partial = !counted && log.partial;
      }
    }
    return { counts, events, activity, compactions, partial };
  };
};

// The rows of the run `runId` and of every run under it, by step and model, and the total of each model.
export const usage = (db, runId, projects = join(homedir(), ".claude/projects")) => {
  const rows = new Map();
  const totals = new Map();
  let missing = 0;
  // The last number counts the turns with a rewrite.
  const add = (map, key, u, rewrite) => {
    const sum = map.get(key) ?? [0, 0, 0, 0, 0, 0, 0];
    [
      u.inputTokens == null ? 0 : u.inputTokens - (u.cachedInputTokens ?? 0) - (u.cacheCreationTokens ?? 0),
      u.cachedInputTokens,
      u.cacheCreationTokens,
      rewrite,
      u.outputTokens,
      u.reasoningTokens,
      rewrite > 0 ? 1 : 0,
    ].forEach((n, i) => (sum[i] += n ?? 0));
    map.set(key, sum);
  };
  const runs = tree(db, runId);
  const steps = agentStarts(db);
  const read = sources(db, projects);
  const session = (label, key, start = 0) => ({
    key, start, children: [], context: { label, model: undefined, start: undefined, peak: undefined, window: undefined, compactions: 0 },
  });
  const sessions = [];
  const starts = new Set();
  for (const run of runs) {
    for (const s of steps(run.id)) {
      const start = `${s.thread}\t${s.turn}`;
      if (starts.has(start)) {
        // A failed restart can leave the previous attempt's link in the step.
        if (s.attempts > 1) missing++;
        continue;
      }
      starts.add(start);
      const role = s.name.replace(/-again(-\d+)?$/, "").replace(/-\d+/g, "");
      const root = session(`${run.label} · ${s.label}`, `${run.label} · ${role}`, ordinal(s.turn));
      sessions.push({ ...root, thread: s.thread, step: s.label });
    }
  }
  const threads = Map.groupBy(sessions, (s) => s.thread);
  const seen = new Set(threads.keys());
  const native = new Set();
  const extra = { input: 0, output: 0 };
  const visit = (thread, owners, transcriptId) => {
    // A planner's steps can share a thread. Charge each turn to the last step that started before it.
    owners.sort((a, b) => a.start - b.start);
    const owner = (turn) => owners.findLast((o) => o.start <= turn) ?? owners[0];
    const { counts, events, activity, compactions, partial } = read(thread, transcriptId);
    if (partial) missing++;
    owners[0].context.compactions = compactions;
    for (const c of events) {
      const context = owner(c.turn).context;
      if (context.start === undefined) {
        context.model = c.model ?? counts.find((t) => t.ordinal === c.turn)?.model;
        context.start = c.size;
        context.window = c.window;
      }
      context.peak = Math.max(context.peak ?? 0, c.size);
    }
    const spent = { input: 0, output: 0 };
    const ledger = { input: 0, output: 0 };
    let context = 0;
    for (const { ordinal, model, turnTokenUsage: u, tokenUsage: last } of counts) {
      const s = owner(ordinal);
      if (!s.start || ordinal === s.start) s.measured = true;
      if (u?.usageStatus !== "complete" || u.inputTokens == null || u.outputTokens == null) missing++;
      if (u?.hasSubagents) s.expectsChildren = true;
      if (u?.otherUsage) {
        ledger.input += u.otherUsage.inputTokens;
        ledger.output += u.otherUsage.outputTokens;
      }
      // A rewrite is a cache write beyond the growth of the context.
      const rewrite = Number.isFinite(last?.inputTokens) ? Math.max(0, (u?.cacheCreationTokens ?? 0) - Math.max(0, last.inputTokens - context)) : 0;
      if (Number.isFinite(last?.inputTokens)) context = last.inputTokens;
      if (u?.inputTokens == null && u?.outputTokens == null) continue;
      const name = (u.models?.join(", ") || model || "—") + (last?.promptCacheTtlMs ? ` (${ttl(last.promptCacheTtlMs)} cache)` : "");
      add(rows, `${s.key}\t${name}`, u, rewrite);
      add(totals, name, u, rewrite);
      spent.input += u.inputTokens ?? 0;
      spent.output += u.outputTokens ?? 0;
    }
    for (const i of activity) {
      const s = owner(ordinal(i.run_id));
      if (i.type === "compaction") {
        s.context.compactions++;
        continue;
      }
      s.foundChild = true;
      const p = JSON.parse(i.payload_json);
      const child = p.childThreadId;
      const id = p.driver === "claudeAgent" ? p.nativeItemRef?.nativeId : undefined;
      if (seen.has(child) || native.has(id)) continue;
      if (child) seen.add(child);
      if (id) native.add(id);
      const step = `${s.step}${s.thread ? " #" : "."}${s.children.length + 1}`;
      const sub = session(`↳ ${step}`, s.thread ? `${s.key} ↳ subagents` : s.key);
      sub.step = step;
      sub.context.title = p.title;
      s.children.push(sub);
      const nested = visit(child, [sub], id);
      // Claude's otherUsage spans native descendants and compaction. App-owned
      // children run in separate processes. Reconcile across turns for background work.
      if (p.origin !== "app_owned") {
        for (const k of ["input", "output"]) {
          ledger[k] -= nested[k];
          spent[k] += nested[k];
        }
      }
    }
    for (const s of owners) if (!s.measured || (s.expectsChildren && !s.foundChild)) missing++;
    for (const k of ["input", "output"]) {
      const rest = Math.max(0, ledger[k]);
      extra[k] += rest;
      spent[k] += rest;
    }
    return spent;
  };
  for (const [thread, owners] of threads) visit(thread, owners);
  const flatten = (s) => [s.context, ...s.children.flatMap(flatten)];
  return { rows, totals, missing, extra, contexts: sessions.flatMap(flatten), til: tilMarkdown(db, runs) };
};

export const markdown = ({ rows, totals, missing, extra }, version) => {
  const line = (cells) => `| ${cells.join(" | ")} |`;
  const head = [line(["step", "model", ...COLUMNS]), line(["---", "---", ...COLUMNS.map(() => "---:")])];
  const cells = ([input, read, write, rewrite, output, reasoning, turns], format = k) =>
    [format(input), format(read), format(write), turns ? `${format(rewrite)} (${turns})` : "0", format(output), format(reasoning)];
  const sorted = (map) => [...map].sort((a, b) => b[1][1] + b[1][2] - (a[1][1] + a[1][2]));
  return [
    `<details><summary>Tokens${missing ? " · partial" : ""}</summary>`,
    "",
    ...head,
    ...sorted(rows).map(([key, sum]) => line([...key.split("\t"), ...cells(sum)])),
    ...sorted(totals).map(([model, sum]) => line(["**total**", model, ...cells(sum, String)])),
    "",
    ...(extra.input || extra.output ? [
      `Beyond the table, the provider reported ${extra.input} input tokens (including cache) and ${extra.output} output tokens without a model breakdown.`,
      "",
    ] : []),
    "`input` excludes cache hits and writes. `rewrite` estimates repeated writes and shows how many turns made them. " +
      "`↳ subagents` includes child turns and Claude transcript calls. " +
      (missing ? `Incomplete turns or sessions: ${missing}. ` : "") + `${version}, \`statev2.sqlite\`.`,
    "",
    "</details>",
  ].join("\n");
};

export const contextMarkdown = (rows, titles = false) => {
  const label = (r) => titles && r.title ? `↳ ${r.title.replace(/[\r\n]+/g, " ")}` : r.label;
  const cell = (n) => (n === undefined ? "—" : k(n));
  return [
    "<details><summary>Context</summary>",
    "",
    "| session | model | start | peak | compactions |",
    "| --- | --- | ---: | ---: | ---: |",
    ...rows.map(
      (r) =>
        `| ${label(r).replaceAll("|", "\\|")} | ${r.model ?? "—"} | ${cell(r.start)} | ${cell(r.peak)}${r.window && r.peak !== undefined ? ` / ${k(r.window)}` : ""} | ${r.compactions} |`,
    ),
    "",
    "`start` is a session's context at its first call, the system prompt included, and `peak` its largest, of the" +
      " model's window. `↳` marks subagents. `—` means unavailable. T3 keeps call events for a day or two.",
    "",
    "</details>",
  ].join("\n");
};

// Read each named step once, regardless of its attempts. The expiry sweep covers unrelated projects.
// Only the numeric fields below may reach GitHub. The hints themselves and errors stay in T3.
const fields = ["proposed", "accepted", "rejected", "shown", "confirmed", "reused", "withdrawn", "invalidated"];
const lookup = ["shown", "invalidated"];
const observed = fields.filter((k) => !lookup.includes(k));
const empty = () => Object.fromEntries(fields.map((field) => [field, 0]));
const countsOf = ({ status, result_json }, keys) => {
  if (status !== "completed") return null;
  try {
    // A step that can ask a person keeps its whole result as a text, and any other one the value alone.
    const decoded = (said) => typeof said === "string" ? fromText(said) : said;
    const counts = decoded(decoded(JSON.parse(result_json))?.value);
    return keys.every((k) => Number.isSafeInteger(counts?.[k]) && counts[k] >= 0) ? counts : null;
  } catch {
    // A result that cannot be decoded counts as missing in the report.
    return null;
  }
};
// The number of hints that a session got in its brief, by its last look at them right before the start (sessions/brief.mjs); null for no such look.
const sentIn = (steps, session) => {
  const last = steps.filter(({ name, status }) => status === "completed" && (name === `${session}/hints` || name.startsWith(`${session}/hints/`))).at(-1);
  const seen = last && fromText(JSON.parse(last.result_json)).seen;
  return typeof seen !== "string" ? null : (seen.match(/^\{/gm) ?? []).length;
};
const tilMarkdown = (db, runs) => {
  const steps = db.prepare(`SELECT name, status, result_json FROM workflow_steps
    WHERE run_id = ? AND kind = 'step' AND (name GLOB 'hints-*' OR name GLOB 'lessons-*' OR name GLOB '*/hints*') ORDER BY rowid`);
  const begun = db.prepare("SELECT 1 FROM workflow_steps WHERE run_id = ? AND kind = 'agent' AND name = ? AND thread_id IS NOT NULL");
  const roles = { coder: empty(), reviewer: empty() };
  const total = empty();
  let missing = 0;
  let found = false;
  for (const run of runs) {
    if (run.workflow !== "review-loop") continue;
    const all = steps.all(run.id);
    for (const step of all) {
      const session = /^(hints|lessons)-((coder|reviewer)-\d+(?:-fresh)?(?:-again(?:-\d+)?)?)$/.exec(step.name);
      if (!session) continue;
      found = true;
      const [, kind, name, role] = session;
      const keys = kind === "hints" ? lookup : observed;
      const counts = countsOf(step, keys);
      if (!counts) {
        missing++;
        continue;
      }
      // A session that failed to start got nothing.
      if (kind === "hints") counts.shown = begun.get(run.id, name) ? sentIn(all, name) ?? counts.shown : 0;
      for (const k of keys) {
        roles[role][k] += counts[k];
        total[k] += counts[k];
      }
    }
  }
  if (!found) return "";
  return [
    `<details><summary>TIL · ${total.reused} reused in other runs · ${total.shown} shown${missing ? " · partial" : ""}</summary>`,
    "",
    "| Activity | Coder | Reviewer | Total |",
    "| --- | ---: | ---: | ---: |",
    ...fields.map((k) => `| ${k} | ${roles.coder[k]} | ${roles.reviewer[k]} | **${total[k]}** |`),
    "",
    "Accepted includes new hints, confirmations and withdrawals. Shown counts appearances in briefs. " +
      "Confirmed counts reported use with fresh evidence. Reused counts confirmations outside the run that offered the hint. " +
      "Invalidated counts matches withheld because cited files changed.",
    ...(missing ? ["", `Partial counts. Steps with missing or failed results: ${missing}.`] : []),
    "",
    "</details>",
  ].join("\n");
};

export const reportMarkdown = (report, version, { titles = false } = {}) =>
  [report.til, markdown(report, version), contextMarkdown(report.contexts, titles)].filter(Boolean).join("\n\n");

if (import.meta.main) try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { titles: { type: "boolean" } } });
  const [runId, file = t3Path("userdata/statev2.sqlite")] = positionals;
  const db = new DatabaseSync(file, { readOnly: true });
  const version = execFileSync("t3", ["--version"], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
  console.log(forPeople(reportMarkdown(usage(db, runId), version, values)));
} catch (error) {
  process.exitCode = 1;
  console.error(forPeople(error.stderr?.trim() || error.stdout?.trim() || error.message));
}
