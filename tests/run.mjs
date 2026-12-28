// Runs the tests in a random order, each within the project's budget for one test.
//
//   bun tests/run.mjs [--seed <number>] [--name <part>] [files...]
//
// It prints the seed: `--seed` with the same files repeats that order, and what a test chooses by `TEST_SEED`. Without files it
// runs every test, and with `--name` those alone whose name has this part.
//
// A test that says nothing of the code fails the run as well. That one is skipped or not written yet, or its file has none or ended in the middle of one.
// Bun counts such a run as passed, so its report decides here. What a file printed shows after a failure in it alone.
import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { quoted } from "../workflows/src/engine/exec.mjs";
import "./support/environment.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { seed: { type: "string" }, name: { type: "string" } } });
const seed = values.seed ?? String(randomInt(2 ** 31));
const asked = positionals.length ? positionals : ["tests/**/*.test.mjs"];
const nothing = asked.filter((one) => !globSync(one).length);
if (nothing.length) {
  console.error(`No test files match ${nothing.join(" ")}`);
  process.exit(1);
}
const files = [...new Set(globSync(asked).map((file) => resolve(file)))].sort();
const seconds = Number(process.env.TEST_BUDGET_SECONDS || 20);
if (!(seconds > 0 && seconds < 2 ** 21)) {
  console.error(`TEST_BUDGET_SECONDS must be a number of seconds, not ${process.env.TEST_BUDGET_SECONDS}`);
  process.exit(1);
}
console.log(`Random order with --seed ${seed}, ${seconds} seconds for one test`);

// The temporary files of all tests. A test that Bun stops at its limit leaves some.
const folder = mkdtempSync(join(tmpdir(), "t3w-tests-"));
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
const report = join(folder, "report.xml");
// A run is the same for each person, agent and host: Bun prints less for an agent and in another form on GitHub, and many machines have no variable for the time zone.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !["TZ", "GITHUB_ACTIONS", "CLAUDECODE", "AGENT", "REPL_ID"].includes(name)));
const run = spawn(process.execPath, [
  // A test often waits for Git or a script, so there is room for more files than processors.
  "test", `--parallel=${availableParallelism() + 1}`, "--randomize", `--seed=${seed}`, `--timeout=${seconds * 1000}`,
  ...(values.name ? [`--test-name-pattern=${values.name.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")}`] : []),
  `--preload=${join(import.meta.dirname, "skipped-suites.mjs")}`, "--reporter=junit", `--reporter-outfile=${report}`, ...files,
], { stdio: ["ignore", "pipe", "pipe"], env: { ...env, TEST_SEED: seed, TMPDIR: folder } });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => run.kill(signal));
const exited = new Promise((done) => run.on("exit", (code, signal) => done(signal ?? code)));
const [end, out, said] = await Promise.all([exited, text(run.stdout), text(run.stderr)]);

const list = (value) => [value ?? []].flat();
// The tests of a suite and of those in it, each with its whole name.
const testsIn = (suite, before = []) => [
  ...list(suite.testcase).map((one) => ({ name: [...before, one["@name"]].join(" "), failed: "failure" in one, skipped: one.skipped })),
  ...list(suite.testsuite).flatMap((inner) => testsIn(inner, [...before, inner["@name"]])),
];
const suites = existsSync(report) ? list(Bun.XML.parse(readFileSync(report, "utf8")).testsuites.testsuite) : [];
const told = new Map(suites.map((suite) => [resolve(suite["@file"]), testsIn(suite)]));
const problems = files.filter((file) => !told.get(file)?.length).map((file) => `${told.has(file) ? "NO TEST in" : "NO END of"} ${file}`);
// Bun also counts a test as skipped that `--name` leaves out.
const tests = [...told.values()].flat().filter(({ name, skipped }) => skipped === undefined || !values.name || name.includes(values.name));
const skipped = tests.filter((one) => one.skipped !== undefined);
problems.push(...skipped.map(({ name, skipped }) => `${skipped["@message"] ?? "SKIPPED"} ${name}`));
const failed = tests.filter((one) => one.failed).length;
// Bun puts what belongs to a file below its name. Of a file that passed, nothing shows.
const parts = [""];
for (const line of said.split("\n")) {
  if (line.endsWith(":") && told.has(resolve(line.slice(0, -1)))) parts.push("");
  parts[parts.length - 1] += `${line}\n`;
}
const passes = (part) => told.get(resolve(part.slice(0, part.indexOf(":\n"))))?.every((one) => !one.failed);
const passed = tests.length - failed - skipped.length;

const ok = end === 0 && passed && !failed && !problems.length;
// What Bun says of the run as a whole can stand below the name of a file that passed. Without a file to blame, all of it shows.
if (!ok) console.log(parts.filter((part) => !(failed || problems.length) || !passes(part)).join("") + out);
for (const problem of problems) console.log(problem);
console.log(`\n${passed} passed, ${failed} failed, ${problems.length} skipped`);
if (!ok) {
  const words = ["--seed", seed, ...(values.name ? ["--name", values.name] : []), ...positionals].map((word) => /^[\w./=-]+$/.test(word) ? word : quoted(word));
  console.error(`Repeat with: mise run test ${words.join(" ")}`);
  process.exitCode = 1;
}
