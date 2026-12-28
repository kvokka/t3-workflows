// What T3 still records of the stands of programs, with their containers and logs. It changes nothing.
//
//   bun --config=/dev/null --no-env-file bin/stand-report.mjs
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { runFiles } from "../src/engine/files.mjs";

function list(...args) {
  const command = ["workflow", ...args, "--json"];
  try {
    const rows = JSON.parse(execFileSync("t3", command, {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20, timeout: 60_000,
    }));
    if (Array.isArray(rows)) return rows;
  } catch {
    // CLI errors and JSON parse errors can quote stored values.
  }
  throw Error(`Could not read t3 ${command.join(" ")}.`);
}

function containers(id) {
  try {
    const out = execFileSync("docker", ["ps", "--quiet", "--filter", `label=com.docker.compose.project=${id}`], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000,
    });
    return out.trim().split(/\s+/).filter(Boolean).length;
  } catch {
    return "unknown (Docker unavailable)";
  }
}

function logsOf(runId, id, evidence) {
  // Owner previews use the round, checks use an attempt number and may reread scripts after a loop.
  if (typeof evidence !== "string" || basename(dirname(evidence)) !== `evidence-${id}`) return "unknown (missing attempt)";
  const tag = basename(evidence);
  if (!/^\d+(?:-again\d+|-\d+(?:-written|-fixed)?)?$/.test(tag)) return "unknown (invalid attempt)";
  try {
    const folder = join(runFiles(runId), `stand-${id}`, tag);
    const files = readdirSync(folder, { withFileTypes: true })
      .filter((file) => file.isFile() && /^stack-(build|up|e2e(?:-\d+-\d+-again)?|down)\.(out|log)$/.test(file.name))
      .map((file) => join(folder, file.name)).sort();
    return files.length ? "\n    " + files.join("\n    ") : "none found";
  } catch (error) {
    return error.code === "ENOENT" ? "none found" : "unknown (cannot list logs)";
  }
}

const statusOf = (run) => run ? `${run.status}${run.retired ? ", retired" : ""}` : "unknown";

function report() {
  if (process.argv.length !== 2) throw Error("Usage: bun --config=/dev/null --no-env-file bin/stand-report.mjs");
  const stands = list("store", "list", "stands/");
  if (!stands.length) return console.log("No stand records found.");
  const programs = [];
  const limit = 500;
  for (let before; ; ) {
    const page = list("list", "--limit", String(limit), ...(before ? ["--before", before] : []));
    programs.push(...page.filter((r) => r.workflow === "program"));
    if (page.length < limit) break;
    before = page.at(-1).runId;
  }
  for (const { key, value } of stands) {
    const match = /^stands\/([\w.-]+)\/([\w.-]+)$/.exec(key);
    if (!match || match.slice(1).some((part) => part === "." || part === "..")) {
      console.log("Invalid stand record key; inspect the store directly.");
      continue;
    }
    const [, runId, id] = match;
    const owner = programs.find((r) => r.runId === runId);
    const tags = owner?.tags?.filter((tag) => tag.startsWith("program-")) ?? [];
    const related = programs.filter((r) => r.runId !== runId && (
      r.tags?.some((tag) => tags.includes(tag)) || r.result?.next === runId || owner?.result?.next === r.runId
    ));
    const result = owner ? (owner.result == null ? "absent" : "present") : "unknown";
    console.log(`Stand ${id} | program run ${runId}: ${statusOf(owner)} | run result: ${result}`);
    console.log(`  Related program runs: ${related.map((r) => `${r.runId} (${statusOf(r)})`).join(", ") || "none found"}`);
    console.log(`  Docker ps (Compose project ${id}): ${containers(id)}`);
    console.log(`  Saved stack logs: ${logsOf(runId, id, value?.env?.STAND_EVIDENCE)}`);
  }
  console.log("Docker counts cover only the matching Compose project in the current context.");
}

try {
  report();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
