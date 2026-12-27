// Runs the tests in a random order, each within the project's budget for one test.
//
//   node tests/run.mjs [--seed <number>] [files...]
//
// It prints the seed: `--seed` with the same files repeats that order, and what a test chooses by `TEST_SEED`. Without files it
// runs every test.
import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { globSync } from "node:fs";
import { availableParallelism } from "node:os";
import { parseArgs } from "node:util";
import "./support/environment.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { seed: { type: "string" } } });
const seed = values.seed ?? String(randomInt(2 ** 31));
const files = globSync(positionals.length ? positionals : "tests/**/*.test.mjs").sort();
if (!files.length) {
  console.error(`No test files match ${positionals.join(" ")}`);
  process.exit(1);
}
const seconds = Number(process.env.TEST_BUDGET_SECONDS || 20);
console.log(`Random order with --seed ${seed}, ${seconds} seconds for one test`);
const run = spawn(process.execPath, [
  // A test often waits for Git or a script, so there is room for more files than processors. Node would run one less.
  "--test", `--test-concurrency=${availableParallelism() + 1}`, "--test-randomize", `--test-random-seed=${seed}`, `--test-timeout=${seconds * 1000}`,
  "--test-reporter=./tests/reporter.mjs", "--test-reporter-destination=stdout", ...files,
], { stdio: "inherit", env: { ...process.env, TEST_SEED: seed } });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => run.kill(signal));
run.on("exit", (code, signal) => {
  if (code || signal) console.error(`Repeat with: node tests/run.mjs --seed ${seed} ${positionals.join(" ")}`);
  process.exit(code ?? 1);
});
