// Checks the prose of every file with Vale and the links between them with Lychee, both also when the first one fails.
// Web links need the network and are left to the documentation check of Engineering Principles.
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";

const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
  .split("\0").filter((file) => file && lstatSync(file, { throwIfNoEntry: false })?.isFile());
if (!files.length) throw new Error("Git lists no files to check");

const vale = ["--config=.vale.ini", "--no-global", "--no-color"];
const run = (file, args) => {
  const { error, status, stdout, stderr } = spawnSync(file, args, { encoding: "utf8", maxBuffer: 64 << 20 });
  if (error) throw error;
  return { status, said: (stdout + stderr).trim() };
};
const report = (what, failed, said) => {
  if (!failed) return;
  process.exitCode = 1;
  console.error(`${what}\n${said}\n`);
};

const sync = run("vale", ["sync", ...vale, "--if-needed", "--plain-progress"]);
report("Vale could not fetch its styles", sync.status !== 0, sync.said);
if (sync.status === 0) {
  // Suggestions leave the exit code at 0. Every finding counts.
  const prose = run("vale", [...vale, "--output=line", "--", ...files]);
  report("Prose", prose.status !== 0 || prose.said !== "", prose.said);
}
const links = run("lychee", ["--offline", "--include-fragments", "--root-dir", ".", "--no-progress", "--mode", "plain", "--", ...files]);
report("Links", links.status !== 0, links.said);
