// The evidence a round keeps, with a temporary project and no T3 server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The Effect operations these helpers use, driven one yield at a time.
const effect = (run) => ({ run, *[Symbol.iterator]() { return yield this; } });
globalThis.Schema = new Proxy(function () {}, { get: () => Schema, apply: () => Schema });
globalThis.Effect = {
  gen: (body) => effect(async () => {
    const steps = body();
    let next = steps.next();
    while (!next.done) next = steps.next(await next.value.run());
    return next.value;
  }),
  promise: effect,
  try: (op) => effect(() => {
    try { return op.try(); } catch (error) { throw op.catch(error); }
  }),
  tryPromise: (op) => effect(op.try),
  succeed: (value) => effect(() => value),
  fail: (error) => effect(() => { throw error; }),
  map: (one, f) => effect(async () => f(await one.run())),
  flatMap: (one, f) => effect(async () => f(await one.run()).run()),
  mapError: (one, f) => effect(async () => {
    try { return await one.run(); } catch (error) { throw f(error); }
  }),
};
const { budgetsOf, checksFrom, checksOf, ciOf, ciOfProject } = await import("./review-loop-ci.mjs");
const root = mkdtempSync(join(tmpdir(), "review-loop-ci-"));
const worktree = join(root, "repo");
const logs = join(root, "logs");
const options = { logs, setup: { worktree }, budgets: { ci: 30 } };
const git = (...args) => execFileSync("git", args, { cwd: worktree, stdio: "pipe" });
const tool = (name, body) => writeFileSync(join(root, name), "#!/bin/sh\n" + body, { mode: 0o755 });
const path = process.env.PATH;
try {
  mkdirSync(worktree);
  process.env.PATH = root + ":" + path;
  tool("mise", "echo '{}'");
  assert.deepEqual(await budgetsOf(worktree).run(), { ci: 300, test: 20 });
  tool("mise", `echo '{"CI_BUDGET_SECONDS":"900"}'`);
  assert.deepEqual(await budgetsOf(worktree).run(), { ci: 900, test: 20 });
  tool("mise", "echo 'project config unreadable' >&2; exit 7");
  await assert.rejects(budgetsOf(worktree).run(), /mise env --json exited 7: project config unreadable/);

  tool("mise", "echo malformed");
  await assert.rejects(budgetsOf(worktree).run(), /mise env --json:.*JSON/s);

  await assert.rejects(ciOfProject(worktree).run(), /no script named ci.*pass "ci"/);
  const scriptFile = join(worktree, "t3.json");
  writeFileSync(scriptFile, "{");
  await assert.rejects(ciOfProject(worktree).run(), /No CI command.*JSON.*pass "ci"/);
  writeFileSync(scriptFile, JSON.stringify({ scripts: [{ name: "ci", command: "make check" }] }));
  assert.equal(await ciOfProject(worktree).run(), "make check");

  git("init", "-q");
  git("config", "user.email", "test@example.org");
  git("config", "user.name", "Test");
  git("config", "core.hooksPath", "/dev/null");
  writeFileSync(join(worktree, "tracked"), "needs formatting\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const ci = 'if grep -q needs tracked; then echo formatted > tracked; echo "test failed"; exit 9; fi; echo "test passed"';
  const result = await ciOf(1, { ...options, ci }).run();
  assert.deepEqual(result.previous.map((p) => p.code), [9]);
  assert.equal(readFileSync(result.previous[0].log, "utf8"), "test failed\n");
  assert.equal(result.code, 0);
  assert.equal(readFileSync(result.log, "utf8"), "test passed\n");

  const requests = ["exit 124", "exit 137", 'rm "$0"', "touch unexpected"].map((command) => ({ command, why: command }));
  const checks = [...checksFrom(requests, "reviewer"), ...checksFrom(requests, "coder")];
  const results = await checksOf(1, checks, options).run();
  for (const by of ["reviewer", "coder"]) {
    const [first, second, missing, skipped] = results.filter((r) => r.by === by);
    assert.deepEqual([first.code, second.code], [124, 137]);
    assert.equal(first.timedOut, false);
    assert.equal(second.timedOut, false);
    assert.ok(missing.excerpt.includes(missing.log));
    assert.match(missing.excerpt, /tail exited 1:.*No such file/);
    assert.match(skipped.skipped, /3 runs per session/);
    assert.equal(skipped.command, "touch unexpected");
  }
  assert.equal(git("status", "--porcelain").length, 0);

  // timeout's signal diagnostic is outside the command log, even when the measured duration rounds to zero.
  tool("timeout", 'echo "timeout: sending signal TERM" >&2; exit 124');
  const stopped = await ciOf(2, { ...options, ci: "true" }).run();
  assert.equal(stopped.timedOut, true);
} finally {
  process.env.PATH = path;
  rmSync(root, { recursive: true, force: true });
}
