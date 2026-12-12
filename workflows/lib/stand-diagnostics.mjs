#!/usr/bin/env node
// Read-only evidence for stand records; stack scripts and log contents are never read or run.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const json = (...args) => JSON.parse(execFileSync("t3", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
const entries = (prefix) => json("workflow", "store", "list", prefix, "--json");
const safe = (s) => typeof s === "string" && /^[a-zA-Z0-9_.-]+$/.test(s) && s !== "." && s !== "..";

try {
  if (process.argv.length !== 2) throw Error("Usage: node stand-diagnostics.mjs");
  const stands = entries("stands/");
  const runs = json("workflow", "list", "--json");
  if (!Array.isArray(stands) || !Array.isArray(runs)) throw Error("Unexpected T3 response");
  for (const { key } of stands) {
    const match = /^stands\/([^/]+)\/([^/]+)$/.exec(key);
    if (!match || !safe(match[1]) || !safe(match[2])) {
      console.log("Invalid stand record key; inspect the store directly.");
      continue;
    }
    const [, runId, id] = match;
    const run = runs.find((r) => r.runId === runId);
    const tags = (run?.tags ?? []).filter((tag) => typeof tag === "string" && tag.startsWith("program-"));
    const related = runs.filter((r) => r.runId !== runId && r.tags?.some((tag) => tags.includes(tag)));
    const result = entries(`run-results/${runId}`).some((entry) => entry.key === `run-results/${runId}`);
    let containers;
    try {
      const out = execFileSync("docker", ["ps", "--quiet", "--filter", `label=com.docker.compose.project=${id}`], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      containers = String(out.trim() ? out.trim().split("\n").length : 0);
    } catch {
      containers = "unknown (Docker unavailable)";
    }
    let logs;
    try {
      logs = readdirSync(join(tmpdir(), `stand-${id}`), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && safe(entry.name))
        .flatMap((entry) => readdirSync(join(tmpdir(), `stand-${id}`, entry.name))
          .filter((name) => /^(stack-up|stack-down)\.(out|log)$/.test(name))
          .map((name) => `${entry.name}/${name}`));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      logs = [];
    }
    console.log(`Stand ${id}; run ${runId}: ${run?.status ?? "unknown"}${run?.retired ? " (retired)" : ""}; result: ${result ? "present" : "absent"}`);
    console.log(`  Related program runs: ${related.map((r) => `${r.runId} (${r.status}${r.retired ? ", retired" : ""})`).join(", ") || "none found"}`);
    console.log(`  Running Docker Compose containers with project ${id}: ${containers}`);
    console.log(`  Temporary stack logs: ${logs.join(", ") || "none found"}`);
    console.log("  Other resources and unfinished work require inspection; a record or absent container does not prove the stand is gone.");
  }
  if (!stands.length) console.log("No stand records found.");
} catch (error) {
  console.error(error.message === "Usage: node stand-diagnostics.mjs" ? error.message : "Stand diagnostics failed; check T3 and temporary directory access.");
  process.exitCode = 1;
}
