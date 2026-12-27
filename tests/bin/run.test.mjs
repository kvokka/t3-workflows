// The runner of these tests (tests/run.mjs with tests/reporter.mjs), as `mise run test` starts it: what it can't count as passed fails it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "../..");
const HEAD = 'import { describe, test } from "node:test"; import { execFileSync } from "node:child_process";\n';
const { NODE_TEST_CONTEXT: _, ...env } = process.env;
// What the runner says of files with these bodies and how it ends. `budget`: the seconds of one test. `args`: what comes before the files.
const runner = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "runner-"));
  t.after(() => rmSync(dir, { recursive: true }));
  return (bodies, { budget = "20", args = [], more = [] } = {}) => {
    const files = Object.entries(bodies).map(([name, body]) => (writeFileSync(join(dir, `${name}.test.mjs`), HEAD + body), relative(root, join(dir, `${name}.test.mjs`))));
    const { status, stdout, stderr } = spawnSync(process.execPath, ["tests/run.mjs", ...args, ...files, ...more], { cwd: root, encoding: "utf8", env: { ...env, TEST_BUDGET_SECONDS: budget } });
    return { status, said: stdout + stderr };
  };
};

test("a run passes with tests that ran whole, and fails for what says nothing of the code", (t) => {
  const run = runner(t);
  const good = 'test("one", () => {}); test("two", () => {});';
  const { status, said } = run({ good });
  assert.equal(status, 0, said);
  assert.match(said, /\n2 passed, 0 failed, 0 skipped\n/);
  for (const [body, says, options] of [
    ['test.skip("later", () => {});', /SKIPPED later/],
    ['test.todo("later");', /TODO later/],
    ['test.todo("later", () => { throw new Error("broken"); });', /TODO later/],
    ["", /NO END of .*bad\.test\.mjs/],
    ['test("live", () => {}); describe.skip("suite", () => { test("ignored", () => { throw new Error("broken"); }); });', /SKIPPED suite/],
    ['describe("nothing", () => {});', /NO TEST in .*bad\.test\.mjs/],
    ['test("cut", async () => { await null; process.exit(0); });', /NO END of .*bad\.test\.mjs/],
    ['test("slow", () => { execFileSync("sleep", ["1.2"]); });', /FAILED .*bad\.test\.mjs:\d+ slow\nIt took 1\.\d of its 1 seconds/, { budget: "1" }],
    ['test("broken", () => { console.log("what it had printed"); throw new Error("broken"); });', /FAILED .* broken\nError: broken[^]*what it had printed/],
  ]) {
    const { status, said } = run({ good, bad: body }, options);
    assert.notEqual(status, 0, body);
    assert.match(said, says);
  }
});

test("a selection that matches nothing in part, and a budget that is no number, fail the run before a test", (t) => {
  const run = runner(t);
  const good = 'test("one", () => {}); test("can\'t two", () => {});';
  for (const [options, says] of [
    [{ more: ["tests/gone.test.mjs"] }, /^No test files match tests\/gone\.test\.mjs$/m],
    [{ budget: "1s" }, /^TEST_BUDGET_SECONDS must be a number of seconds, not 1s$/m],
    [{ args: ["--name", "can't nine"] }, /^0 passed, 0 failed, 0 skipped\n[^]*^Repeat with: mise run test --seed \d+ --name 'can'\\''t nine' /m],
  ]) {
    const { status, said } = run({ good }, options);
    assert.notEqual(status, 0);
    assert.match(said, says);
  }
  const { status, said } = run({ good, other: 'test("three", () => {});' }, { args: ["--name", "can't two"] });
  assert.deepEqual([status, /\n1 passed, 0 failed, 0 skipped\n/.test(said)], [0, true], said);
});
