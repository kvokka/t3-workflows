// Exercise the workflow steps with the gh and t3 command results under the test's control.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { homedir } from "node:os";
import { mock } from "node:test";

const calls = [];
let ghCode = 0;
let t3Code = 0;
mock.method(childProcess, "execFile", (file, args, { cwd }, done) => {
  calls.push({ file, args, cwd });
  const code = file === "gh" ? ghCode : t3Code;
  done(code ? { code } : null, '{"comments":[]}', code ? "offline" : "");
});
syncBuiltinESMExports();

const value = function* (v) { return v; };
globalThis.Effect = {
  gen: (body) => body(),
  promise: function* (run) { return yield run(); },
  flatMap: function* (effect, next) { return yield* next(yield* effect); },
  map: function* (effect, fn) { return fn(yield* effect); },
  fail: function* (error) { throw error; },
  succeed: value,
  void: [],
};
globalThis.Schema = new Proxy(function () {}, { get: () => Schema, apply: () => Schema });
globalThis.Option = { isNone: () => false };
const journal = [];
const step = (_name, _opts, effect) => effect;
step.try = function* (name, _opts, effect) {
  try {
    const result = yield* effect;
    journal.push([name, "done"]);
    return { outcome: "done", value: result };
  } catch (err) {
    journal.push([name, "failed", err.message]);
    return { outcome: "failed", reason: err.message };
  }
};
globalThis.T3 = {
  step,
  ask: (name, spec) => {
    journal.push([name, "ask", spec]);
    return value({ value: { choice: "stop" } });
  },
};
const run = async (effect) => {
  let next = effect.next();
  while (!next.done) next = effect.next(await next.value);
  return next.value;
};

const { questions } = await import("./github.mjs");
const { persist } = await import("./persist.mjs");
const spec = { title: "Choose", data: { question: "Which branch?" }, choices: [{ value: "stop" }] };
const ask = (issue, threads, private_) => run(questions("/repo", issue, "run", threads)("owner", spec, private_));

await ask("issue", { watcher: "watch", thread: "origin" }, "stand login");
const [view, comment, send] = calls.splice(0);
assert.equal(view.file, "gh");
assert.match(comment.args.at(-1), /Which branch\?/);
assert.deepEqual(send.args.slice(0, 3), ["thread", "send", "watch"]);
assert.equal(send.cwd, homedir());
assert.match(send.args[3], /Which branch\?/);
assert.doesNotMatch(JSON.stringify([view, comment, send]), /stand login/);
assert.equal(journal.at(-1)[2].data.question, "Which branch?\n\nstand login");

journal.length = 0;
t3Code = 7;
await ask(null, { thread: "origin" });
assert.deepEqual(calls.splice(0).map((c) => c.args.slice(0, 3)), [["thread", "send", "origin"]]);
assert.deepEqual(journal.map(([name, outcome]) => [name, outcome]), [["notify-owner", "failed"], ["owner", "ask"]]);
assert.match(journal[0][2], /origin exited 7: .*offline/);
assert.equal(journal[1][2], spec);

journal.length = 0;
await ask(null, {});
assert.deepEqual(calls, []);
assert.deepEqual(journal, [["owner", "ask", spec]]);

// Even when its issue is unavailable, a stuck session tells its watcher and asks the owner.
journal.length = 0;
ghCode = 1;
t3Code = 0;
const failed = () => value({ outcome: "failed", reason: "Message exceeds 100 characters" });
const tell = { runId: "run", who: "coder", cwd: "/repo", issue: "issue", thread: "watch", where: "/repo" };
assert.equal(await run(persist("build", failed, tell)), null);
assert.deepEqual(journal.map(([, outcome]) => outcome), ["failed", "done", "ask"]);
assert.match(calls.at(-1).args[3], /Message exceeds 100 characters/);
