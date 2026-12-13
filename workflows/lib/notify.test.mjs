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
let state = { threadId: "lost", status: "failed", activeRunId: null };
mock.method(childProcess, "execFile", (file, args, { cwd }, done) => {
  calls.push({ file, args, cwd });
  if (file === "t3" && args[1] === "show") return done(null, JSON.stringify({ thread: state, error: "PRIVATE-provider", messages: [{ role: "assistant", text: "PRIVATE-answer" }] }), "");
  const code = file === "gh" ? ghCode : t3Code;
  done(code ? { code } : null, '{"data":{"resource":{"comments":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}', code ? "offline" : "");
});
syncBuiltinESMExports();

const journal = [];
T3.step = fakeStep((name, _options, body) => Effect.map(body, (result) => {
  journal.push(result?.outcome === "failed" ? [name, "failed", result.reason] : [name, "done"]);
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
const failed = () => Effect.succeed({ outcome: "failed", reason: "Message exceeds 100 characters PRIVATE-brief" });
const tell = { runId: "run", who: "coder", cwd: "/repo", issue: "issue", thread: "watch", where: "/repo" };
assert.equal(await persist("build", failed, tell).run(), null);
assert.deepEqual(journal.map(([, outcome]) => outcome), ["done", "failed", "done", "ask"]);
assert.match(calls.at(-1).args[3], /Brief too large/);
assert.doesNotMatch(JSON.stringify(calls.splice(0)), /PRIVATE|Message exceeds/);
assert.match(journal.at(-1)[2].data.body, /PRIVATE-brief/);

ghCode = 0;
const thread = { threadId: "lost" };
const interrupted = "the agent's turn was cut short: disconnected";
const attempt = async (reason, answer, expected, previous = thread) => {
  const started = [];
  let asked;
  T3.ask = (_, spec) => {
    asked = spec;
    return Effect.succeed(answer && { value: { choice: answer, reason: "verified" } });
  };
  const result = persist("coder-1", (name, more, correction) => {
    started.push({ name, more, correction });
    return Effect.succeed({ outcome: "failed", reason: reason + " PRIVATE-detail", thread: previous });
  }, { ...tell, where: "PRIVATE-path", who: "PRIVATE-who" }).run();
  if (previous && (!state || state.activeRunId || state.status === "running"))
    await assert.rejects(result, /Agent stop unconfirmed/);
  else assert.equal(await result, null);
  assert.deepEqual(started.map((s) => s.name), expected);
  const publicCalls = calls.splice(0).filter(({ args }) => ["send", "comment"].includes(args[1]));
  assert.equal(publicCalls.length, 2);
  for (const { args } of publicCalls) assert.match(args.join(" "), /workflows\?run=run/);
  assert.doesNotMatch(JSON.stringify([publicCalls, asked.title, asked.choices]), /PRIVATE/);
  assert.match(asked.data.body, /PRIVATE-detail.*PRIVATE-path/s);
  if (previous) assert.match(asked.data.body, /PRIVATE-provider.*PRIVATE-answer/s);
  return started;
};

for (const reason of [
  "the agent's turn was stopped: by user", "the agent's turn was stopped: it was not done after 2h",
  interrupted + "; its turn could not be stopped", "unknown", "the agent could not be started: offline",
  "the agent's result did not fit: missing field", "the agent did not return a result: none accepted",
]) await attempt(reason, null, ["coder-1"]);
await attempt(interrupted, "stop", ["coder-1"], null);
const failedState = state;
for (state of [null, { ...state, status: "running" }, { ...state, activeRunId: "other" }, { ...state, status: "interrupted" }])
  await attempt(interrupted, null, ["coder-1"]);
state = failedState;
const [, retry] = await attempt(interrupted, "stop", ["coder-1", "coder-1-again"]);
assert.match(retry.more, /PRIVATE-provider.*PRIVATE-answer/s);
assert.equal(retry.correction, undefined);

for (const [reason, correction] of [["the agent's result did not fit: bad score", thread], ["the agent's turn was stopped: by user", undefined]]) {
  let asks = 0;
  T3.ask = () => Effect.sync(() => (++asks, { value: { choice: "again", reason: "verified" } }));
  const result = await persist("agent", (name, more, target) => {
    if (name === "agent") return Effect.succeed({ outcome: "failed", reason, thread });
    assert.equal(target, correction);
    assert.match(more, /verified/);
    if (target) assert.match(more, /Do not redo/);
    return Effect.succeed({ outcome: "done" });
  }, tell).run();
  assert.equal(asks, 1);
  assert.equal(result.outcome, "done");
}
