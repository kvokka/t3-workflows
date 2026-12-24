// Exercise the workflow steps with the gh and t3 command results under the test's control.
import assert from "node:assert/strict";
import { test } from "node:test";
import { commands, fakeStep, records, refused } from "../support/runtime.mjs";

const calls = [];
let ghCode = 0;
const answers = [];
let state = { threadId: "lost", status: "failed", activeRunId: null };
commands.on = (file, args, { cwd }) => {
  calls.push({ file, args, cwd });
  if (file === "t3" && args[1] === "send") {
    answers.push(args[3]);
    return "";
  }
  if (file === "t3" && args[1] === "show") return { thread: state, error: "PRIVATE-provider", messages: [{ role: "assistant", text: "PRIVATE-answer" }] };
  const comments = '{"data":{"resource":{"comments":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}';
  return file === "gh" && ghCode ? refused("offline", comments) : comments;
};

const journal = [];
T3.step = fakeStep((name, _options, body) => Effect.map(body, (result) => {
  journal.push(result?.outcome === "failed" ? [name, "failed", result.reason] : [name, "done", result]);
  return result;
}));
T3.ask = (name, spec) => {
  journal.push([name, "ask", spec]);
  return Effect.succeed({ value: { choice: "stop" } });
};

const { ASKS, questions } = await import("../../workflows/src/github/github.mjs");
const { persist } = await import("../../workflows/src/sessions/persist.mjs");
const spec = { title: "Choose", kind: "work", decide: "Which branch?", why: "two fit.", facts: ["main is old", null], folded: { Plan: "the plan", Summary: null }, choices: [{ value: "stop", description: "End it" }] };
const ask = (issue, threads, private_) => questions("/repo", issue, "run", threads)("owner", spec, private_).run();
const { notify } = await import("../../workflows/src/engine/shell.mjs");
const failed = () => Effect.succeed({ outcome: "failed", reason: "Message exceeds 100 characters PRIVATE-brief" });
const tell = { runId: "run", who: "coder", cwd: "/repo", issue: "issue", thread: "watch", where: "/repo" };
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
  const publicCalls = calls.splice(0).filter(({ args }) => args[1] === "comment");
  assert.equal(publicCalls.length, 1);
  const saved = records.get(`notifications/watch/run/notify-coder-1%2Fstuck-${expected.length}`);
  for (const text of [publicCalls[0].args.at(-1), saved]) assert.match(text, /workflows\?run=run/);
  assert.doesNotMatch(JSON.stringify([publicCalls, saved, asked.title, asked.choices]), /PRIVATE/);
  assert.match(asked.data.body, /PRIVATE-detail.*PRIVATE-path/s);
  if (previous) assert.match(asked.data.body, /PRIVATE-provider.*PRIVATE-answer/s);
  return started;
};

test("a question goes to the issue and to a notice in T3 without the private details, which only T3's own question shows", async () => {
  await ask("issue", { watcher: "watch", thread: "origin" }, "stand login");
  const [view, comment] = calls.splice(0);
  const notice = records.get("notifications/watch/run/notify-owner");
  assert.equal(view.file, "gh");
  assert.match(comment.args.at(-1), /Which branch\?/);
  assert.match(notice, /Which branch\?/);
  assert.deepEqual(answers, []);
  assert.doesNotMatch(JSON.stringify([view, comment, notice]), /stand login/);
  assert.match(comment.args.at(-1), /Which branch\?.*two fit.*main is old.*`stop`: End it.*<summary>Plan<.*the plan/s);
  // T3 shows `data.body` of a question, and nothing else of its data.
  const shown = journal.at(-1)[2];
  assert.deepEqual(Object.keys(shown.data), ["body"]);
  assert.match(shown.data.body, /^\*\*Which branch\?\*\*\n\nWhy you are asked: two fit\.\n\nmain is old\n\nstand login\n\nOn GitHub: issue\n\n<details>\n<summary>Plan<\/summary>\n\nthe plan\n\n<\/details>$/);
  assert.ok(shown.kind in ASKS);
});

test("a notice stays in T3 under a key of its thread and run, and no command sends it to the thread", async () => {
  journal.length = 0;
  await notify("notify", "origin", "run", "Report").run();
  await ask(null, { thread: "origin" });
  assert.deepEqual(answers, []);
  assert.deepEqual(calls.splice(0), []);
  assert.deepEqual(journal.map(([name]) => name), ["notify", "notify-owner", "owner"]);
  assert.match(journal[0][2], /Pending.*notifications\/origin\/run\/notify/);
  assert.equal(records.get("notifications/origin/run/notify"), "Report");
  assert.match(records.get("notifications/origin/run/notify-owner"), /Which branch\?/);
  await notify("notify", "origin/other", "run", "Other").run();
  assert.equal(records.get("notifications/origin%2Fother/run/notify"), "Other");
});

test("with neither an issue nor a thread, only the owner is asked", async () => {
  journal.length = 0;
  await ask(null, {});
  assert.deepEqual(calls, []);
  assert.deepEqual(journal.map(([name, outcome]) => [name, outcome]), [["owner", "ask"]]);
});

test("even when its issue is unavailable, a stuck session leaves a notice and asks the owner", async () => {
  journal.length = 0;
  ghCode = 1;
  assert.equal(await persist("build", failed, tell).run(), null);
  assert.deepEqual(journal.map(([, outcome]) => outcome), ["done", "failed", "done", "ask"]);
  const stuck = records.get("notifications/watch/run/notify-build%2Fstuck-1");
  assert.match(stuck, /Brief too large/);
  assert.doesNotMatch(JSON.stringify([calls.splice(0), stuck]), /PRIVATE|Message exceeds/);
  assert.match(journal.at(-1)[2].data.body, /PRIVATE-brief/);
});

test("a failed agent asks the owner without another start: the issue and the notice link the run and hold nothing private, the question in T3 holds the detail", async () => {
  ghCode = 0;
  for (const reason of [
    "the agent's turn was stopped: by user", "the agent's turn was stopped: it was not done after 2h",
    interrupted + "; its turn could not be stopped", "unknown", "the agent could not be started: offline",
    "the agent's result did not fit: missing field", "the agent did not return a result: none accepted",
  ]) await attempt(reason, null, ["coder-1"]);
});

test("an interrupted turn starts once more only on a thread that has stopped, with what that thread last said", async () => {
  await attempt(interrupted, "stop", ["coder-1"], null);
  const failedState = state;
  for (state of [null, { ...state, status: "running" }, { ...state, activeRunId: "other" }, { ...state, status: "interrupted" }])
    await attempt(interrupted, null, ["coder-1"]);
  state = failedState;
  const [, retry] = await attempt(interrupted, "stop", ["coder-1", "coder-1-again"]);
  assert.match(retry.more, /PRIVATE-provider.*PRIVATE-answer/s);
  assert.equal(retry.correction, undefined);
});

test("after the owner's `again`, a result that did not fit is corrected in its thread and a stopped turn starts anew, each with the owner's reason", async () => {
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
});

test("none of the scenarios above sent a message to a thread", () => {
  assert.deepEqual(answers, []);
});
