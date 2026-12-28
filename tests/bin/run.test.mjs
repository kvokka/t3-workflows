// The runner of these tests (tests/run.mjs), as `mise run test` starts it: what it can't count as passed fails it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "../..");
const HEAD = 'import { describe, test } from "node:test"; import { execFileSync } from "node:child_process";\n';
// What the runner says of files with these bodies and how it ends. `budget`: the seconds of one test. `args`: what comes before the files.
const runner = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "runner-"));
  t.after(() => rmSync(dir, { recursive: true }));
  return (bodies, { budget = "20", args = [], more = [] } = {}) => {
    const files = Object.entries(bodies).map(([name, body]) => (writeFileSync(join(dir, `${name}.test.mjs`), HEAD + body), relative(root, join(dir, `${name}.test.mjs`))));
    const { status, stdout, stderr } = spawnSync(process.execPath, ["tests/run.mjs", ...args, ...files, ...more], { cwd: root, encoding: "utf8", env: { ...process.env, TEST_BUDGET_SECONDS: budget } });
    return { status, said: stdout + stderr };
  };
};

test("a run passes with tests that ran whole, and fails for what says nothing of the code", (t) => {
  const run = runner(t);
  const good = 'test("one", () => { console.log("noise"); }); test("two", () => {});';
  const { status, said } = run({ good });
  assert.equal(status, 0, said);
  assert.match(said, /\n2 passed, 0 failed, 0 skipped\n/);
  for (const [body, says, options] of [
    ['test.skip("later", () => {});', /SKIPPED later/],
    ['test.todo("later");', /TODO later/],
    ['test.todo("later", () => { throw new Error("broken"); });', /TODO later/],
    ["", /NO TEST in .*bad\.test\.mjs/],
    ['test("live", () => {}); describe.skip("suite", () => { test("ignored", () => { throw new Error("broken"); }); });', /SKIPPED suite/],
    ['describe("nothing", () => {});', /NO TEST in .*bad\.test\.mjs/],
    ['test("cut", async () => { await null; process.exit(0); });', /bad\.test\.mjs \(worker crashed: exit code 0\)/],
    ['test("slow", () => { execFileSync("sleep", ["1.2"]); });', /\(fail\) slow \[1\d{3}\.\d+ms\]\n.*timed out after 1000ms/, { budget: "1" }],
    ['test("broken", () => { console.log("what it had printed"); throw new Error("broken"); });', /bad\.test\.mjs:\n[^]*what it had printed[^]*error: broken\n[^]*\(fail\) broken/],
  ]) {
    const { status, said } = run({ good, bad: body }, options);
    assert.notEqual(status, 0, body);
    assert.match(said, says);
    assert.doesNotMatch(said, /noise/);
  }
});

test("a selection that matches nothing in part, and a budget that is no number, fail the run before a test", (t) => {
  const run = runner(t);
  const good = 'test("one", () => {}); test("can\'t two", () => {});';
  for (const [options, says] of [
    [{ more: ["tests/gone.test.mjs"] }, /^No test files match tests\/gone\.test\.mjs$/m],
    [{ budget: "1s" }, /^TEST_BUDGET_SECONDS must be a number of seconds, not 1s$/m],
    [{ args: ["--name", "can't nine"] }, /matched 0 tests[^]*^0 passed, 0 failed, 0 skipped\n[^]*^Repeat with: mise run test --seed \d+ --name 'can'\\''t nine' /m],
  ]) {
    const { status, said } = run({ good }, options);
    assert.notEqual(status, 0);
    assert.match(said, says);
  }
  const { status, said } = run({ good, other: 'test("three", () => {});' }, { args: ["--name", "can't two"] });
  assert.deepEqual([status, /\n1 passed, 0 failed, 0 skipped\n/.test(said)], [0, true], said);
  // A test that the selection leaves out counts for nothing, and a skipped one in it still fails the run.
  const later = run({ good, other: 'test.skip("three", () => {});' }, { args: ["--name", "three"] });
  assert.notEqual(later.status, 0);
  assert.match(later.said, /^SKIPPED three\n\n0 passed, 0 failed, 1 skipped$/m);
});

test("the seed that a run prints repeats its order, and another run has another one", (t) => {
  const run = runner(t);
  const order = join(mkdtempSync(join(tmpdir(), "order-")), "order");
  t.after(() => rmSync(dirname(order), { recursive: true }));
  const names = `for (let i = 0; i < 30; i++) test("t" + i, () => appendFileSync(${JSON.stringify(order)}, i + " "));`;
  const ran = (...args) => {
    rmSync(order, { force: true });
    const { said } = run({ many: `import { appendFileSync } from "node:fs"; ${names}` }, { args });
    return [/--seed (\d+)/.exec(said)[1], readFileSync(order, "utf8")];
  };
  const [seed, first] = ran();
  assert.deepEqual(ran("--seed", seed), [seed, first]);
  assert.notEqual(ran()[1], first);
});
