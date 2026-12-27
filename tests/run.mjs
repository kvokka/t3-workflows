// Runs the tests in a random order, each within the project's budget for one test.
//
//   node tests/run.mjs [--seed <number>] [--name <part>] [files...]
//
// It prints the seed: `--seed` with the same files repeats that order, and what a test chooses by `TEST_SEED`. Without files it
// runs every test, and with `--name` those alone whose name has this part.
import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { globSync } from "node:fs";
import { availableParallelism } from "node:os";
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
const files = globSync(asked).sort();
const seconds = Number(process.env.TEST_BUDGET_SECONDS || 20);
if (!(seconds > 0 && seconds < 2 ** 21)) {
  console.error(`TEST_BUDGET_SECONDS must be a number of seconds, not ${process.env.TEST_BUDGET_SECONDS}`);
  process.exit(1);
}
console.log(`Random order with --seed ${seed}, ${seconds} seconds for one test`);
const run = spawn(process.execPath, [
  // A test often waits for Git or a script, so there is room for more files than processors. Node would run one less.
  "--test", `--test-concurrency=${availableParallelism() + 1}`, "--test-randomize", `--test-random-seed=${seed}`, `--test-timeout=${seconds * 1000}`,
  ...(values.name ? [`--test-name-pattern=${values.name.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")}`] : []),
  "--test-reporter=./tests/reporter.mjs", "--test-reporter-destination=stdout", ...files,
], { stdio: "inherit", env: { ...process.env, TEST_SEED: seed, TEST_SECONDS: String(seconds), TEST_NAME: values.name ?? "", TEST_FILES: JSON.stringify(files) } });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => run.kill(signal));
run.on("exit", (code, signal) => {
  const line = ["--seed", seed, ...(values.name ? ["--name", values.name] : []), ...positionals].map((word) => /^[\w./=-]+$/.test(word) ? word : quoted(word)).join(" ");
  if (code || signal) console.error(`Repeat with: mise run test ${line}`);
  process.exit(code ?? 1);
});
