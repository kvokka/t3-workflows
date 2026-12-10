// Exercise the workflow steps with the gh and t3 command results under the test's control.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { homedir } from "node:os";
import { mock } from "node:test";
import "./test-runtime.mjs";

const calls = [];
let ghCode = 0;
let t3Code = 0;
mock.method(childProcess, "execFile", (file, args, { cwd }, done) => {
  calls.push({ file, args, cwd });
  const code = file === "gh" ? ghCode : t3Code;
  done(code ? { code } : null, '{"comments":[]}', code ? "offline" : "");
});
syncBuiltinESMExports();

const journal = [];
const tryStep = T3.step.try;
T3.step.try = (name, options, body) => Effect.map(tryStep(name, options, body), (result) => {
  journal.push([name, result.outcome, result.reason]);
  return result;
});
T3.ask = (name, spec) => {
  journal.push([name, "ask", spec]);
  return Effect.succeed({ value: { choice: "stop" } });
};

const { questions } = await import("./github.mjs");
const { persist } = await import("./persist.mjs");
const spec = { title: "Choose", data: { question: "Which branch?" }, choices: [{ value: "stop" }] };
const ask = (issue, threads, private_) => questions("/repo", issue, "run", threads)("owner", spec, private_).run();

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
const failed = () => Effect.succeed({ outcome: "failed", reason: "Message exceeds 100 characters" });
const tell = { runId: "run", who: "coder", cwd: "/repo", issue: "issue", thread: "watch", where: "/repo" };
assert.equal(await persist("build", failed, tell).run(), null);
assert.deepEqual(journal.map(([, outcome]) => outcome), ["failed", "done", "ask"]);
assert.match(calls.at(-1).args[3], /Message exceeds 100 characters/);
