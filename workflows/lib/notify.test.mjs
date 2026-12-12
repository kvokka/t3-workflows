// Exercise the workflow steps with the gh and t3 command results under the test's control.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { homedir } from "node:os";
import { mock } from "node:test";
import { fakeStep } from "./test-runtime.mjs";

const calls = [];
let ghCode = 0;
let t3Code = 0;
mock.method(childProcess, "execFile", (file, args, { cwd }, done) => {
  calls.push({ file, args, cwd });
  const code = file === "gh" ? ghCode : t3Code;
  done(code ? { code } : null, '{"data":{"resource":{"comments":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}', code ? "offline" : "");
});
syncBuiltinESMExports();

const journal = [];
T3.step = fakeStep((name, _options, body) => Effect.map(body, (result) => {
  journal.push(result.outcome === "failed" ? [name, "failed", result.reason] : [name, "done"]);
  return result;
}));
T3.ask = (name, spec) => {
  journal.push([name, "ask", spec]);
  return Effect.succeed({ value: { choice: "stop" } });
};

const { ASKS, questions } = await import("./github.mjs");
const { persist } = await import("./persist.mjs");
const spec = { title: "Choose", kind: "work", decide: "Which branch?", why: "two fit.", facts: ["main is old", null], folded: { Plan: "the plan", Summary: null }, choices: [{ value: "stop", description: "End it" }] };
const ask = (issue, threads, private_) => questions("/repo", issue, "run", threads)("owner", spec, private_).run();

await ask("issue", { watcher: "watch", thread: "origin" }, "stand login");
const [view, comment, send] = calls.splice(0);
assert.equal(view.file, "gh");
assert.match(comment.args.at(-1), /Which branch\?/);
assert.deepEqual(send.args.slice(0, 3), ["thread", "send", "watch"]);
assert.equal(send.cwd, homedir());
assert.match(send.args[3], /Which branch\?/);
assert.doesNotMatch(JSON.stringify([view, comment, send]), /stand login/);
assert.match(comment.args.at(-1), /Which branch\?.*two fit.*main is old.*`stop`: End it.*<summary>Plan<.*the plan/s);
// T3 shows `data.body` of a question, and nothing else of its data.
const shown = journal.at(-1)[2];
assert.deepEqual(Object.keys(shown.data), ["body"]);
assert.match(shown.data.body, /^\*\*Which branch\?\*\*\n\nWhy you are asked: two fit\.\n\nmain is old\n\nstand login\n\nOn GitHub: issue\n\n<details>\n<summary>Plan<\/summary>\n\nthe plan\n\n<\/details>$/);
assert.ok(shown.kind in ASKS);

journal.length = 0;
t3Code = 7;
await ask(null, { thread: "origin" });
assert.deepEqual(calls.splice(0).map((c) => c.args.slice(0, 3)), [["thread", "send", "origin"]]);
assert.deepEqual(journal.map(([name, outcome]) => [name, outcome]), [["notify-owner", "failed"], ["owner", "ask"]]);
assert.match(journal[0][2], /origin exited 7: .*offline/);

journal.length = 0;
await ask(null, {});
assert.deepEqual(calls, []);
assert.deepEqual(journal.map(([name, outcome]) => [name, outcome]), [["owner", "ask"]]);

// Even when its issue is unavailable, a stuck session tells its watcher and asks the owner.
journal.length = 0;
ghCode = 1;
t3Code = 0;
const failed = () => Effect.succeed({ outcome: "failed", reason: "Message exceeds 100 characters" });
const tell = { runId: "run", who: "coder", cwd: "/repo", issue: "issue", thread: "watch", where: "/repo" };
assert.equal(await persist("build", failed, tell).run(), null);
assert.deepEqual(journal.map(([, outcome]) => outcome), ["done", "failed", "done", "ask"]);
assert.match(calls.at(-1).args[3], /Message exceeds 100 characters/);
