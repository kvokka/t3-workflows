// Looks up the tools, GitHub Actions and packages of the project among the known vulnerabilities.
// A finding fails the check when the latest release is free of it. The others are listed: only their publisher can
// resolve those.
import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";

const run = (file, args) => {
  const { error, status, stdout, stderr } = spawnSync(file, args, { encoding: "utf8", maxBuffer: 64 << 20, timeout: 60_000 });
  if (error) throw error;
  return { status, stdout, stderr };
};
const audit = (names) => {
  const { status, stdout, stderr } = run("mise", ["audit", "--no-global", "--json", ...names]);
  const report = stdout.trim() ? JSON.parse(stdout) : null;
  // The report omits a version that did not resolve. Only the exit code and the errors tell.
  if (!report || stderr.includes("mise ERROR") || (status !== 0 && !report.vulnerabilities.length))
    throw new Error(`mise audit ${names.join(" ")} gave no complete report:\n${stderr}`);
  return report.vulnerabilities;
};

const actions = globSync(".github/workflows/*.yml")
  .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/uses: ([\w.-]+\/[\w.-]+)[^@\s]*@(v[\d.]+)/g)].map(([, name, version]) => `github:${name}@${version}`));
if (!actions.length) throw new Error("Found no pinned actions: check the pattern of this script");

let failed = false;
const seen = new Set();
for (const { tool, version, id, summary, url } of [...audit([]), ...audit(actions)]) {
  if (seen.has(`${tool} ${id}`)) continue;
  seen.add(`${tool} ${id}`);
  const helps = !audit([`${tool}@latest`]).some((finding) => finding.id === id);
  failed ||= helps;
  console.log(`${tool} ${version}: ${summary} (${url}). ${helps ? "Update it." : "The latest release has it too."}`);
}
const { status, stdout, stderr } = run("bun", ["audit"]);
if (status !== 0) {
  failed = true;
  console.log(stdout || stderr);
}
if (failed) process.exitCode = 1;
