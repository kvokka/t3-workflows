// The tokens a run of a workflow spent, with the runs it started, as a markdown table:
//
//   node ~/.t3/workflows/lib/usage.mjs <runId>
//
// A plain node script, not imported by T3: a workflow runs it with `exec`, and a change needs no restart. It reads
// T3's own database, not an API: the footer names the T3 version it ran on, for when an update moves the tables.
// A run's children are those with its id as `parent.runId` of their input (`child` in lib/shell.mjs); a session's
// tokens are T3's count of each of its turns, with the size of its context at the turn's last call.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const COLUMNS = ["input", "cache read", "cache write", "rewrite", "output", "reasoning"];
const ttl = (ms) => (ms >= 36e5 ? `${ms / 36e5}h` : `${ms / 6e4}m`);
// The number in a step's turn_id is the turn it started in its thread.
const ordinal = (step) => Number(step.turn_id.match(/:ordinal:(\d+)$/)[1]);

// The rows of the run `runId` and of every run under it, by step and model, and the total of each model.
export const usage = (db, runId) => {
  const rows = new Map();
  const totals = new Map();
  let missing = 0;
  // The last number counts the turns with a rewrite.
  const add = (map, key, u, rewrite) => {
    const sum = map.get(key) ?? [0, 0, 0, 0, 0, 0, 0];
    [
      u.inputTokens - u.cachedInputTokens - u.cacheCreationTokens,
      u.cachedInputTokens,
      u.cacheCreationTokens,
      rewrite,
      u.outputTokens,
      u.reasoningTokens,
      rewrite > 0 ? 1 : 0,
    ].forEach((n, i) => (sum[i] += n ?? 0));
    map.set(key, sum);
  };
  const runs = [{ id: runId, label: db.prepare("SELECT workflow FROM workflow_runs WHERE run_id = ?").get(runId)?.workflow }];
  if (!runs[0].label) throw new Error(`no run ${runId}`);
  const children = db.prepare("SELECT run_id, workflow, idempotency_key FROM workflow_runs WHERE json_extract(input_json, '$.parent.runId') = ?");
  const steps = db.prepare("SELECT name, thread_id, turn_id FROM workflow_steps WHERE run_id = ? AND kind = 'agent' AND thread_id IS NOT NULL");
  const turns = db.prepare("SELECT ordinal, payload_json FROM orchestration_v2_projection_provider_turns WHERE thread_id = ? ORDER BY ordinal, started_at");
  for (const run of runs) {
    for (const c of children.all(run.id)) {
      // A loop's key is `<epic run>/<wave>/<repo>`: the part after its parent tells the loops of one epic apart.
      const tail = c.idempotency_key.startsWith(`${run.id}/`) ? ` ${c.idempotency_key.slice(run.id.length + 1)}` : "";
      runs.push({ id: c.run_id, label: `${c.workflow}${tail}` });
    }
    // Steps may share a thread (the planner's rounds), and an agent may take more than one turn: a turn is the last
    // step's that started at or before it.
    for (const [thread, owners] of Map.groupBy(steps.all(run.id), (s) => s.thread_id)) {
      owners.sort((a, b) => ordinal(a) - ordinal(b));
      let context = 0;
      for (const turn of turns.all(thread)) {
        const { turnTokenUsage: u, tokenUsage: last } = JSON.parse(turn.payload_json);
        if (!u || u.usageStatus !== "complete") missing++;
        if (!u) continue;
        // What the turn wrote to the cache beyond what its context grew by: a context the cache held and lost, an
        // expired cache above all. A provider that reports no cache writes has none.
        const rewrite = last ? Math.max(0, (u.cacheCreationTokens ?? 0) - Math.max(0, last.inputTokens - context)) : 0;
        if (last) context = last.inputTokens;
        const s = owners.findLast((o) => ordinal(o) <= turn.ordinal) ?? owners[0];
        // `coder-3` and `reviewer-2-again` are the coder and the reviewer: one row for every round.
        const step = `${run.label} · ${s.name.replace(/-again(-\d+)?$/, "").replace(/-\d+/g, "")}`;
        const model = u.models.join(", ") + (last?.promptCacheTtlMs ? ` (${ttl(last.promptCacheTtlMs)} cache)` : "");
        add(rows, `${step}\t${model}`, u, rewrite);
        add(totals, model, u, rewrite);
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
      ` (an expired cache above all), with the number of turns that did. ${missing ? `${missing} turns have no full count. ` : ""}${version}, \`statev2.sqlite\`.`,
    "",
    "</details>",
  ].join("\n");
};

if (import.meta.main) {
  const [runId, file = join(homedir(), ".t3/userdata/statev2.sqlite")] = process.argv.slice(2);
  const db = new DatabaseSync(file, { readOnly: true });
  console.log(markdown(usage(db, runId), execFileSync("t3", ["--version"], { encoding: "utf8" }).trim()));
}
