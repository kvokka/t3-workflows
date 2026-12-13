// The hint counts, tokens and context of a run and the runs it started, as Markdown tables.
//
//   node ~/.t3/workflows/lib/usage.mjs <runId>
//
// A plain node script, not imported by T3: a workflow runs it with `exec`, and a change needs no restart. It reads
// T3's own database, not an API: the footer names the T3 version it ran on, for when an update moves the tables.
// A run's children are those whose input names it, `waited` (`child` in lib/shell.mjs); a session's
// tokens are T3's count of each of its turns, with the size of its context at the turn's last call. Its context is
// T3's record of each call, kept for a day or two; a subagent of Claude Code has no count in T3, so its tokens and
// its calls are read from Claude's own transcript.
import { execFileSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fromText } from "./step.mjs";

const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const COLUMNS = ["input", "cache read", "cache write", "rewrite", "output", "reasoning"];
const ttl = (ms) => (ms >= 36e5 ? `${ms / 36e5}h` : `${ms / 6e4}m`);
// The number at the end of a step's turn_id or of an item's run_id is the turn of its thread.
const ordinal = (id) => Number(id.match(/:ordinal:(\d+)$/)[1]);
const STEPS = "SELECT name, thread_id, turn_id FROM workflow_steps WHERE run_id = ? AND kind = 'agent' AND thread_id IS NOT NULL ORDER BY rowid";

// The calls of the subagent `id` of Claude Code, from its transcript under `projects`: each response once, with its
// usage; and the transcript's compactions. None when the transcript is gone.
const transcript = (projects, id) => {
  const [file] = globSync(`*/*/subagents/agent-${id}.jsonl`, { cwd: projects });
  if (!file) return { calls: [], compactions: 0 };
  const lines = readFileSync(join(projects, file), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  // A response of several blocks is a line per block, each with the response's usage.
  const calls = new Map(lines.flatMap(({ message: m }, i) => (m?.usage ? [[m.id ?? i, { model: m.model, ...m.usage }]] : [])));
  return { calls: [...calls.values()], compactions: lines.filter((l) => l.subtype === "compact_boundary").length };
};
const size = (c) => c.input_tokens + (c.cache_read_input_tokens ?? 0) + (c.cache_creation_input_tokens ?? 0);

// The run `runId` and every run under it, each with its label.
const tree = (db, runId) => {
  const workflow = db.prepare("SELECT workflow FROM workflow_runs WHERE run_id = ?").get(runId)?.workflow;
  const runs = [{ id: runId, workflow, label: workflow }];
  if (!workflow) throw new Error(`no run ${runId}`);
  const children = db.prepare("SELECT run_id, workflow, idempotency_key FROM workflow_runs WHERE json_extract(input_json, '$.waited.run') = ?");
  for (const run of runs) {
    for (const c of children.all(run.id)) {
      // A loop's key is `<epic run>/<wave>/<repo>`: the part after its parent tells the loops of one epic apart.
      const tail = c.idempotency_key.startsWith(`${run.id}/`) ? ` ${c.idempotency_key.slice(run.id.length + 1)}` : "";
      runs.push({ id: c.run_id, workflow: c.workflow, label: `${c.workflow}${tail}` });
    }
  }
  return runs;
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
      u.inputTokens - (u.cachedInputTokens ?? 0) - (u.cacheCreationTokens ?? 0),
      u.cachedInputTokens,
      u.cacheCreationTokens,
      rewrite,
      u.outputTokens,
      u.reasoningTokens,
      rewrite > 0 ? 1 : 0,
    ].forEach((n, i) => (sum[i] += n ?? 0));
    map.set(key, sum);
  };
  const steps = db.prepare(STEPS);
  const turns = db.prepare("SELECT ordinal, payload_json FROM orchestration_v2_projection_provider_turns WHERE thread_id = ? ORDER BY ordinal, started_at");
  const subagents = db.prepare(`SELECT run_id, payload_json FROM orchestration_v2_projection_turn_items
    WHERE thread_id = ? AND run_id IS NOT NULL AND type = 'subagent' ORDER BY ordinal`);
  for (const run of tree(db, runId)) {
    // Steps may share a thread (the planner's rounds), and an agent may take more than one turn: a turn is the last
    // step's that started at or before it.
    for (const [thread, owners] of Map.groupBy(steps.all(run.id), (s) => s.thread_id)) {
      owners.sort((a, b) => ordinal(a.turn_id) - ordinal(b.turn_id));
      // `coder-3` and `reviewer-2-again` are the coder and the reviewer: one row for every round.
      const stepOf = (turn) =>
        `${run.label} · ${(owners.findLast((o) => ordinal(o.turn_id) <= turn) ?? owners[0]).name.replace(/-again(-\d+)?$/, "").replace(/-\d+/g, "")}`;
      let context = 0;
      for (const turn of turns.all(thread)) {
        const { turnTokenUsage: u, tokenUsage: last } = JSON.parse(turn.payload_json);
        if (!u || u.usageStatus !== "complete") missing++;
        // A turn T3 has no count for (`unavailable`) is only counted as missing.
        if (u?.inputTokens === undefined) continue;
        // What the turn wrote to the cache beyond what its context grew by: a context the cache held and lost, an
        // expired cache above all. A provider that reports no cache writes has none.
        const rewrite = last ? Math.max(0, (u.cacheCreationTokens ?? 0) - Math.max(0, last.inputTokens - context)) : 0;
        if (last) context = last.inputTokens;
        const model = (u.models?.join(", ") || "—") + (last?.promptCacheTtlMs ? ` (${ttl(last.promptCacheTtlMs)} cache)` : "");
        add(rows, `${stepOf(turn.ordinal)}\t${model}`, u, rewrite);
        add(totals, model, u, rewrite);
      }
      // A subagent of Claude Code, under the step whose turn started it: each of its calls is counted like a turn.
      for (const i of subagents.all(thread)) {
        const p = JSON.parse(i.payload_json);
        if (p.driver !== "claudeAgent" || !p.nativeItemRef?.nativeId) continue;
        const { calls } = transcript(projects, p.nativeItemRef.nativeId);
        const long = calls.some((c) => c.cache_creation?.ephemeral_1h_input_tokens > 0);
        let context = 0;
        for (const c of calls) {
          const rewrite = Math.max(0, (c.cache_creation_input_tokens ?? 0) - Math.max(0, size(c) - context));
          context = size(c);
          const model = `${c.model} (${long ? "1h" : "5m"} cache)`;
          const cu = {
            inputTokens: size(c),
            cachedInputTokens: c.cache_read_input_tokens ?? 0,
            cacheCreationTokens: c.cache_creation_input_tokens ?? 0,
            outputTokens: c.output_tokens ?? 0,
            reasoningTokens: c.output_tokens_details?.thinking_tokens ?? 0,
          };
          add(rows, `${stepOf(ordinal(i.run_id))} ↳ subagents\t${model}`, cu, rewrite);
          add(totals, model, cu, rewrite);
        }
      }
    }
  }
  return { rows, totals, missing };
};

export const markdown = ({ rows, totals, missing }, version) => {
  const line = (cells) => `| ${cells.join(" | ")} |`;
  const head = [line(["step", "model", ...COLUMNS]), line(["---", "---", ...COLUMNS.map(() => "---:")])];
  const cells = ([input, read, write, rewrite, output, reasoning, turns]) =>
    [k(input), k(read), k(write), turns ? `${k(rewrite)} (${turns})` : "0", k(output), k(reasoning)];
  const sorted = (map) => [...map].sort((a, b) => b[1][1] + b[1][2] - (a[1][1] + a[1][2]));
  return [
    "<details><summary>Tokens</summary>",
    "",
    ...head,
    ...sorted(rows).map(([key, sum]) => line([...key.split("\t"), ...cells(sum)])),
    ...sorted(totals).map(([model, sum]) => line(["**total**", model, ...cells(sum)])),
    "",
    `\`input\` is what no cache held. \`rewrite\` is the part of \`cache write\` that wrote again what the cache had held` +
      ` (an expired cache above all), with the number of turns that did; \`↳ subagents\` are the subagents of Claude Code` +
      ` a step started, counted by their calls. ${missing ? `${missing} turns have no full count. ` : ""}${version}, \`statev2.sqlite\`.`,
    "",
    "</details>",
  ].join("\n");
};

// Every session of the run `runId` and of the runs under it, in the order the steps started, each followed by its
// subagents: the context at its first call and at its largest, the model's window, and the compactions.
export const contexts = (db, runId, projects = join(homedir(), ".claude/projects")) => {
  const steps = db.prepare(STEPS);
  // Codex names its model only on the turn.
  const calls = db.prepare(`SELECT json_extract(e.payload_json, '$.ordinal') AS turn,
      COALESCE(json_extract(e.payload_json, '$.model'), (SELECT json_extract(t.payload_json, '$.model')
        FROM orchestration_v2_projection_provider_turns t WHERE t.thread_id = e.stream_id AND t.ordinal = json_extract(e.payload_json, '$.ordinal'))) AS model,
      json_extract(e.payload_json, '$.tokenUsage.inputTokens') AS size, json_extract(e.payload_json, '$.tokenUsage.maxTokens') AS window
    FROM orchestration_events e
    WHERE stream_id = ? AND application_event_version = 2 AND aggregate_kind = 'thread' AND event_type = 'provider-turn.updated'
      AND json_extract(e.payload_json, '$.tokenUsage.inputTokens') IS NOT NULL
    ORDER BY sequence`);
  const items = db.prepare(`SELECT run_id, type, payload_json FROM orchestration_v2_projection_turn_items
    WHERE thread_id = ? AND run_id IS NOT NULL AND type IN ('compaction', 'subagent') ORDER BY ordinal`);
  const session = (label, list, compactions) => ({
    label,
    model: list[0]?.model,
    start: list[0]?.size,
    peak: list.length ? Math.max(...list.map((c) => c.size)) : undefined,
    window: list[0]?.window,
    compactions,
  });
  const claude = (id) => {
    const { calls, compactions } = transcript(projects, id);
    return [calls.filter((c) => size(c)).map((c) => ({ model: c.model, size: size(c) })), compactions];
  };
  // A subagent T3 started has a thread of its own; Claude Code's own subagents have their transcript, Codex's nothing.
  const subagent = (p) => {
    const label = `↳ ${p.title}`;
    const own = p.childThreadId ? calls.all(p.childThreadId) : [];
    if (own.length) return session(label, own, items.all(p.childThreadId).filter((i) => i.type === "compaction").length);
    if (p.driver === "claudeAgent" && p.nativeItemRef?.nativeId) return session(label, ...claude(p.nativeItemRef.nativeId));
    return session(label, [], 0);
  };
  const rows = [];
  for (const run of tree(db, runId)) {
    const all = steps.all(run.id);
    const stats = new Map(all.map((s) => [s, { calls: [], compactions: 0, subagents: [] }]));
    for (const [thread, owners] of Map.groupBy(all, (s) => s.thread_id)) {
      owners.sort((a, b) => ordinal(a.turn_id) - ordinal(b.turn_id));
      const owner = (turn) => stats.get(owners.findLast((o) => ordinal(o.turn_id) <= turn) ?? owners[0]);
      for (const c of calls.all(thread)) owner(c.turn).calls.push(c);
      for (const i of items.all(thread)) {
        const s = owner(ordinal(i.run_id));
        if (i.type === "compaction") s.compactions++;
        else s.subagents.push(subagent(JSON.parse(i.payload_json)));
      }
    }
    for (const [s, st] of stats) rows.push(session(`${run.label} · ${s.name}`, st.calls, st.compactions), ...st.subagents);
  }
  return rows;
};

export const contextMarkdown = (rows) => {
  const cell = (n) => (n === undefined ? "—" : k(n));
  return [
    "<details><summary>Context</summary>",
    "",
    "| session | model | start | peak | compactions |",
    "| --- | --- | ---: | ---: | ---: |",
    ...rows.map(
      (r) =>
        `| ${r.label.replaceAll("|", "\\|")} | ${r.model ?? "—"} | ${cell(r.start)} | ${cell(r.peak)}${r.window && r.peak !== undefined ? ` / ${k(r.window)}` : ""} | ${r.compactions} |`,
    ),
    "",
    "`start` is a session's context at its first call, the system prompt included, and `peak` its largest, of the" +
      " model's window. `↳` is a subagent of the session above it. `—`: T3 keeps a session's calls for a day or two," +
      " and Codex's own subagents have none.",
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
    const text = JSON.parse(result_json)?.value;
    const counts = typeof text === "string" && fromText(text);
    return keys.every((k) => Number.isSafeInteger(counts?.[k]) && counts[k] >= 0) ? counts : null;
  } catch {
    // A result that cannot be decoded counts as missing in the report.
    return null;
  }
};
export const tilMarkdown = (db, runId) => {
  const steps = db.prepare(`SELECT name, status, result_json FROM workflow_steps
    WHERE run_id = ? AND kind = 'step' AND (name GLOB 'hints-*' OR name GLOB 'lessons-*')`);
  const roles = { coder: empty(), reviewer: empty() };
  const total = empty();
  let missing = 0;
  let found = false;
  for (const run of tree(db, runId)) {
    if (run.workflow !== "review-loop") continue;
    for (const step of steps.all(run.id)) {
      const session = /^(hints|lessons)-(coder|reviewer)-\d+(?:-again(?:-\d+)?)?$/.exec(step.name);
      if (!session) continue;
      found = true;
      const [, kind, role] = session;
      const keys = kind === "hints" ? lookup : observed;
      const counts = countsOf(step, keys);
      if (!counts) {
        missing++;
        continue;
      }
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

if (import.meta.main) {
  const [runId, file = join(homedir(), ".t3/userdata/statev2.sqlite")] = process.argv.slice(2);
  const db = new DatabaseSync(file, { readOnly: true });
  const til = tilMarkdown(db, runId);
  if (til) console.log(til + "\n");
  console.log(markdown(usage(db, runId), execFileSync("t3", ["--version"], { encoding: "utf8" }).trim()));
  console.log(`\n${contextMarkdown(contexts(db, runId))}`);
}
