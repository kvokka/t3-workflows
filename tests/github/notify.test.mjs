// What a run tells its owner: a question on the issue, a notice in T3 and the question there, and what each may hold.
// And a session that failed: what starts again by itself and what is asked first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { commands, fakeStep, records, refused, replay } from "../support/runtime.mjs";

const { beginExecution, endExecution, watch } = await import("../../workflows/src/engine/executions.mjs");
const { notify } = await import("../../workflows/src/engine/notices.mjs");
const { ASKS, questions } = await import("../../workflows/src/github/questions.mjs");
const { persist } = await import("../../workflows/src/sessions/persist.mjs");

const issue = "https://github.com/o/shop/issues/1";
const lost = { threadId: "lost" };
const idle = { threadId: "lost", status: "failed", activeRunId: null };
// A run with nothing told yet: `journal` its steps and questions, `state` what T3 shows of the thread `lost`, and
// `choice` the owner's answer, null when they withdrew the question.
let hub, journal, state, choice;
const begin = () => {
  records.clear();
  hub = fakeGitHub("https://github.com/o/shop");
  [journal, state, choice] = [[], idle, "stop"];
  commands.on = (file, args) => {
    if (file !== "t3") return;
    // A message to a thread starts a turn, and could answer a question it was never meant for.
    assert.equal(args[1], "show", args.join(" "));
    return { thread: state, error: "PRIVATE-provider", messages: [{ role: "assistant", text: "PRIVATE-answer" }] };
  };
  T3.step = fakeStep((name, _, body) => Effect.map(body, (result) => {
    journal.push(result?.outcome === "failed" ? [name, "failed", result.reason] : [name, "done", result]);
    return result;
  }));
  T3.ask = (name, spec) => {
    journal.push([name, "ask", spec]);
    return Effect.succeed(choice && { value: { choice, reason: "verified" } });
  };
};
const spec = { title: "Choose", kind: "work", decide: "Which branch?", why: "two fit.", facts: ["main is old", null], folded: { Plan: "the plan", Summary: null }, choices: [{ value: "stop", description: "End it" }] };
const ask = (on, thread, private_) => questions("/repo", on, "run", { thread })("owner", spec, private_).run();
const notice = (name) => records.get(`notifications/watch/run/${name}`);
const tell = { runId: "run", who: "PRIVATE-who", cwd: "/repo", issue, thread: "watch", where: "PRIVATE-path" };
// A session whose every attempt fails with `reason` in the thread `previous`; the attempts it took.
const failing = async (reason, attempts, previous = lost) => {
  const started = [];
  const result = persist("coder-1", (name, more, correction) => {
    started.push({ name, more, correction });
    return Effect.succeed({ outcome: "failed", reason: `${reason} PRIVATE-detail`, thread: previous });
  }, tell).run();
  if (previous && (!state || state.activeRunId || state.status === "running"))
    await assert.rejects(result, /Agent stop unconfirmed/);
  else assert.equal(await result, null);
  assert.deepEqual(started.map((s) => s.name), attempts);
  const [, , asked] = journal.find(([, what]) => what === "ask");
  const saved = notice(`notify-coder-1%2Fstuck-${attempts.length}`);
  assert.equal(hub.written.length, 1);
  for (const text of [hub.written[0].body, saved]) assert.match(text, /workflows\?run=run/);
  assert.doesNotMatch(JSON.stringify([hub.written, saved, asked.title, asked.choices]), /PRIVATE/);
  assert.match(asked.data.body, /PRIVATE-detail.*PRIVATE-path/s);
  if (previous) assert.match(asked.data.body, /PRIVATE-provider.*PRIVATE-answer/s);
  return started;
};
const interrupted = "the agent's turn was cut short: disconnected";

test("a question goes to the issue and to a notice in T3 without the private details, which only T3's own question shows", async () => {
  begin();
  await ask(issue, "watch", "stand login");
  const [{ body }] = hub.written;
  assert.match(body, /Which branch\?.*two fit.*main is old.*`stop`: End it.*<summary>Plan<.*the plan/s);
  assert.match(notice("notify-owner"), /Which branch\?/);
  assert.doesNotMatch(JSON.stringify([hub.calls, notice("notify-owner")]), /stand login/);
  // T3 shows `data.body` of a question, and nothing else of its data.
  const shown = journal.at(-1)[2];
  assert.deepEqual(Object.keys(shown.data), ["body"]);
  assert.equal(shown.data.body, "**Which branch?**\n\nWhy you are asked: two fit.\n\nmain is old\n\nstand login\n\n" +
    `On GitHub: ${issue}\n\n<details>\n<summary>Plan</summary>\n\nthe plan\n\n</details>`);
  assert.ok(shown.kind in ASKS);
});

test("a notice stays in T3 under a key of its thread and run, and a retry leaves one copy", async () => {
  begin();
  for (const text of ["Draft", "Report"]) await notify("notify", "origin", "run", text).run();
  await notify("notify", "origin/other", "run", "Other").run();
  assert.deepEqual([...records], [["notifications/origin/run/notify", "Report"], ["notifications/origin%2Fother/run/notify", "Other"]]);
  assert.match(journal[0][2], /Pending.*notifications\/origin\/run\/notify/);
  await ask(null, "watch");
  assert.match(notice("notify-owner"), /Which branch\?/);
  assert.deepEqual(hub.calls, []);
});

test("with neither an issue nor a thread, only the owner is asked", async () => {
  begin();
  await ask(null);
  assert.deepEqual([hub.calls, [...records]], [[], []]);
  assert.deepEqual(journal.map(([name, what]) => [name, what]), [["owner", "ask"]]);
});

test("even when its issue is unavailable, a session whose brief T3 refused leaves a notice and asks the owner, without another start", async () => {
  begin();
  hub.on = () => refused("offline");
  const failed = () => Effect.succeed({ outcome: "failed", reason: "Message exceeds 100 characters PRIVATE-brief" });
  choice = "again"; // no choice of this question
  assert.equal(await persist("build", failed, tell).run(), null);
  assert.deepEqual(journal.map(([, what]) => what), ["done", "done", "done", "ask"]);
  assert.match(journal[1][2], /outcome: failed\nreason: .*offline/);
  const stuck = notice("notify-build%2Fstuck-1");
  assert.match(stuck, /Brief too large/);
  assert.doesNotMatch(JSON.stringify([hub.calls, stuck]), /PRIVATE|Message exceeds/);
  assert.match(journal.at(-1)[2].data.body, /PRIVATE-brief/);
});

test("a failed session asks the owner without another start: the issue and the notice link the run and hold nothing private, the question in T3 holds the detail", async () => {
  for (const reason of [
    "the agent's turn was stopped: by user", "the agent's turn was stopped: it was not done after 2h",
    `${interrupted}; its turn could not be stopped`, "unknown", "the agent could not be started: offline",
    "the agent's result did not fit: missing field", "the agent did not return a result: none accepted",
  ]) {
    begin();
    choice = null;
    await failing(reason, ["coder-1"]);
  }
});

test("an interrupted turn starts once more by itself, only on a thread that has stopped, with what that thread last said", async () => {
  begin();
  await failing(interrupted, ["coder-1"], null);
  for (const shown of [null, { ...idle, status: "running" }, { ...idle, activeRunId: "other" }, { ...idle, status: "interrupted" }]) {
    begin();
    [state, choice] = [shown, null];
    await failing(interrupted, ["coder-1"]);
  }
  begin();
  const [, retry] = await failing(interrupted, ["coder-1", "coder-1-again"]);
  assert.match(retry.more, /PRIVATE-provider.*PRIVATE-answer/s);
  assert.equal(retry.correction, undefined);
});

test("after the owner's `again`, a result that did not fit is corrected in its thread and a stopped turn starts anew, each with the owner's reason", async () => {
  for (const [reason, correction] of [["the agent's result did not fit: bad score", lost], ["the agent's turn was stopped: by user", undefined]]) {
    begin();
    choice = "again";
    const result = await persist("agent", (name, more, target) => {
      if (name === "agent") return Effect.succeed({ outcome: "failed", reason, thread: lost });
      assert.equal(target, correction);
      assert.match(more, /verified/);
      if (target) assert.match(more, /Do not redo/);
      return Effect.succeed({ outcome: "done" });
    }, tell).run();
    assert.equal(journal.filter(([, what]) => what === "ask").length, 1);
    assert.equal(result.outcome, "done");
  }
});

// A run whose issue ends its work, over its journal. `play()`: an execution of its body, after a restart of the server when `restarted`. T3 asks a question
// once and has it from then on. `down`: where the server stops, right before or after the step of this name or the question itself.
const waiting = (t) => {
  begin();
  endExecution("run");
  const history = replay();
  const run = { closed: false, looks: 0, down: "", answer: { value: { choice: "stop", reason: "" } } };
  const stop = (at) => { if (run.down === at) throw new Error("the server stopped"); };
  const { step } = T3;
  const watched = (go) => (name, ...rest) => Effect.map(go(name, ...rest), (value) => (stop(`after ${name}`), value));
  T3.step = Object.assign(watched(step), { try: watched(step.try) });
  const asked = history.ask(() => Effect.sync(() => (stop("the answer"), run.answer)));
  T3.ask = (...args) => Effect.andThen(Effect.sync(() => stop("before the question")), asked(...args));
  t.after(() => { T3.step = step; endExecution("run"); });
  const on = commands.on;
  commands.on = (file, args) => args[1] === "show" && args[0] === "workflow" ? undefined : on(file, args);
  run.play = async (restarted) => {
    if (restarted) endExecution("run");
    beginExecution("run");
    watch("run", issue, Effect.sync(() => { run.looks++; if (run.closed === null) throw new Error("GitHub is away"); return run.closed; }), () => new Error("Somebody closed the issue"));
    return history.run(questions("/repo", issue, "run", { thread: "watch" })("owner", spec)).then((answer) => answer.value.choice, ({ message }) => message);
  };
  run.told = () => [hub.written.length, [...records.keys()].filter((key) => key.startsWith("notifications/")).length, history.sessions.has("owner")];
  return run;
};
for (const [where, told] of [["after gh-owner", [1, 0, false]], ["after notify-owner", [1, 1, false]], ["before the question", [1, 1, false]]])
  test(`a run that stops ${where} asks nothing while its issue is closed or GitHub can't say, and once after that`, async (t) => {
    for (const restarted of [true, false]) {
      const run = waiting(t);
      run.down = where;
      assert.equal(await run.play(), "the server stopped");
      run.down = "";
      for (const [closed, says] of [[true, /Somebody closed the issue/], [null, /GitHub is away|Somebody closed the issue/], [true, /Somebody closed the issue/]]) {
        run.closed = closed;
        assert.match(await run.play(restarted), says);
        assert.deepEqual(run.told(), told);
      }
      run.closed = false;
      assert.equal(await run.play(restarted), "stop");
      assert.deepEqual(run.told(), [1, 1, true]);
    }
  });

test("a question that T3 has already asked stays the one question, also where somebody closes the issue meanwhile", async (t) => {
  for (const restarted of [true, false]) {
    const run = waiting(t);
    run.down = "the answer";
    assert.equal(await run.play(), "the server stopped");
    run.closed = true;
    const { looks } = run;
    assert.equal(await run.play(restarted), "the server stopped");
    run.down = "";
    assert.equal(await run.play(restarted), "stop");
    assert.deepEqual([run.looks, run.told()], [looks, [1, 1, true]]);
  }
});
