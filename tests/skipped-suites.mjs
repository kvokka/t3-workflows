// Loaded before each test file. Bun leaves a suite of `node:test` that is skipped out of its report, so each one counts as a skipped test here.
import runner from "node:test";
import { syncBuiltinESMExports } from "node:module";

const { describe, test } = runner;
const suite = (name, options, body) => options?.skip ? test.skip(name) : describe(name, options, body);
runner.describe = runner.suite = Object.assign(suite, describe, { skip: (name) => test.skip(name) });
syncBuiltinESMExports();
