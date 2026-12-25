// Looks up the tools, GitHub Actions, Git hook repositories and packages of the project among the known vulnerabilities.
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
const pinned = (files, pattern) => files.flatMap((file) => [...readFileSync(file, "utf8").matchAll(pattern)].map(([, name, version]) => ({ name, version })));

const actions = pinned(globSync(".github/workflows/*.yml"), /uses: ([\w.-]+\/[\w.-]+)[^@\s]*@(v[\d.]+)/g);
const hooks = pinned([".pre-commit-config.yaml"], /repo: https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\s+rev: (v[\d.]+)/g);
if (!actions.length || !hooks.length) throw new Error("Found no pinned actions or hooks: check the patterns of this script");

let failed = false;
const seen = new Set();
for (const { tool, version, id, summary, url } of [...audit([]), ...audit([...actions, ...hooks].map(({ name, version }) => `github:${name}@${version}`))]) {
  if (seen.has(`${tool} ${id}`)) continue;
  seen.add(`${tool} ${id}`);
  const helps = !audit([`${tool}@latest`]).some((finding) => finding.id === id);
  failed ||= helps;
  console.log(`${tool} ${version}: ${summary} (${url}). ${helps ? "Update it." : "The latest release has it too."}`);
}
for (const folder of [".", "workflows"]) {
  const { status, stdout, stderr } = run("npm", ["audit", "--prefix", folder]);
  if (status !== 0) {
    failed = true;
    console.log(stdout || stderr);
  }
}
if (failed) process.exitCode = 1;
