// An agent session that dies. The engine starts a dead session once more by itself with the same brief, and a plain
// `agent` that dies again pauses the run without a word to anyone: T3 tells no one of a paused run, nor of a question
// a run waits on. So a workflow starts its sessions through `persist`: the next session is told why the last one died,
// and when that one dies too, the owner is told on the issue and in the thread that watches the run, and asked.
// T3 reads an imported file once: a change here needs a restart of the server.
import { homedir } from "node:os";
import { comment, marker } from "./github.mjs";
import { exec } from "./shell.mjs";

const S = Schema;
const LAST = 3; // the last messages of a dead session the next one gets
const SAID = 4000; // characters of them

// Why a session died: the engine's reason, the provider's error and the last messages of its thread.
const deathOf = (failed) =>
  Effect.gen(function* () {
    if (!failed.thread) return failed.reason;
    const shown = yield* exec("t3", ["thread", "show", failed.thread.threadId, "--json", "--messages", "20"], homedir());
    if (shown.code !== 0) return `${failed.reason} (its thread ${failed.thread.threadId} cannot be read)`;
    const { error, messages } = JSON.parse(shown.stdout);
    const said = messages
      .filter((m) => m.role === "assistant")
      .slice(-LAST)
      .map((m) => `> ${m.text.replaceAll("\n", "\n> ")}`)
      .join("\n>\n")
      .slice(-SAID);
    return (
      `${failed.reason}, in the thread ${failed.thread.threadId}.` +
      (error ? ` The provider said: ${error}` : "") +
      (said ? `\n\nIts last messages:\n${said}` : "")
    );
  });

// What the next session is told of the one that died.
const toldOf = (died) =>
  `\n\n## The session before you died\n\nThe session before you on this step died: ${died}\n\nGo on from what it ` +
  "found, and do not repeat what it was doing when it died. When the provider refused its content, reach the same " +
  "check another way: through the project's own tests and tools, with no code that hooks into or stops other processes.";

// `start(name, told)` starts a session as the step `name` with `agent.try`; `told` is added to its brief (empty for the
// first). A session that dies is started again once, told why; one that dies after that is told to the owner (`tell`:
// `runId`, `who`, `cwd`, and `issue` and `thread` when the run has them; `where`: what the owner needs to look at) and
// waits for the owner's word. The result of the last session, or null when the owner ends the run.
export const persist = (name, start, tell) =>
  Effect.gen(function* () {
    let result = yield* start(name, "");
    for (let n = 1; result.outcome === "failed"; n++) {
      const died = yield* T3.step(`${name}/died-${n}`, { returns: S.String }, deathOf(result));
      const word = n > 1 ? yield* stuck(`${name}/stuck-${n - 1}`, tell, died) : "";
      if (word === null) return null;
      result = yield* start(n === 1 ? `${name}-again` : `${name}-again-${n}`, toldOf(died) + (word ? `\n\nThe owner, starting you: ${word}` : ""));
    }
    return result;
  });

// The owner told on the issue and in the watching thread, then asked: null to end the run, else the owner's reason
// for the next session ("" for none).
const stuck = (name, { runId, who, cwd, issue, thread, where }, died) =>
  Effect.gen(function* () {
    const text =
      `The run ${runId} cannot go on by itself: ${who} died twice in a row, the last time: ${died}\n\n${where}\n\n` +
      `The run waits for the owner's word, the question \`${name}\`: in T3, or ` +
      `\`t3 workflow signal --run ${runId} --wait ${name} '{"choice":"again"}'\` to start a new session (told why ` +
      `this one died), \`'{"choice":"stop"}'\` to end the run.`;
    // A run with neither an issue nor a watching thread still asks: T3 shows the question among those that need the owner.
    yield* T3.step.try(
      `${name}/tell`,
      { returns: S.Number },
      Effect.gen(function* () {
        if (issue) yield* comment(cwd, issue, marker("stuck", runId, name), `## A run is stuck\n\n${text}`);
        if (!thread) return 0;
        const sent = yield* exec("t3", ["thread", "send", thread, `${text}\n\nTell the owner this, in the language you speak with them; do nothing else.`], homedir());
        return sent.code;
      }),
    );
    const answer = yield* T3.ask(name, {
      title: `A session died twice · ${who}`,
      kind: "owner",
      data: { question: text },
      choices: [
        { value: "again", description: "Start a new session, told why the last one died; a reason goes to it." },
        { value: "stop", description: "End the run. The branch keeps the work." },
      ],
    });
    // A question withdrawn unanswered starts a new session: the next death asks again.
    if (Option.isNone(answer)) return "";
    return answer.value.choice === "stop" ? null : (answer.value.reason?.trim() ?? "");
  });
