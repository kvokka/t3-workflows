// What keeps a run from stopping silently where it cannot go on by itself: T3 tells no one of a paused run, nor of a
// question a run waits on.
// - An agent session that dies. The engine starts a dead session once more by itself with the same brief, and a plain
//   `agent` that dies again pauses the run without a word to anyone. So a workflow starts its sessions through
//   `persist`: the next session is told why the last one died, and when that one dies too, the owner is told on the
//   issue and in the thread that watches the run, and asked. A session that T3 refuses to start, its brief too large,
//   is not started again with the same brief: the owner is told and asked at once.
// - A run of another workflow that cannot be started (`child`): a failed step would pause the run, so the owner is told
//   and asked as well.
import { homedir } from "node:os";
import { comment, marker } from "./github.mjs";
import { RunEnd, exec, startRun } from "./shell.mjs";

const S = Schema;
const LAST = 3; // the last messages of a dead session the next one gets
const SAID = 4000; // characters of them
// T3's refusal to start a session whose brief is over its limit of size.
export const tooLarge = (reason) => /Message exceeds [\d,]+ characters/.test(reason ?? "");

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
      const word = tooLarge(result.reason)
        ? yield* stuck(`${name}/too-large-${n}`, tell, {
            title: `A brief is too large · ${tell.who}`,
            why: `T3 refused to start ${tell.who}, as its brief is too large, and refuses the same brief again: ${result.reason}`,
            choices: [{ value: "stop", description: "End the run. The branch keeps the work." }],
          })
        : n > 1
          ? yield* stuck(`${name}/stuck-${n - 1}`, tell, {
              title: `A session died twice · ${tell.who}`,
              why: `${tell.who} died twice in a row, the last time: ${died}`,
              again: "start a new session (told why this one died)",
              choices: [
                { value: "again", description: "Start a new session, told why the last one died; a reason goes to it." },
                { value: "stop", description: "End the run. The branch keeps the work." },
              ],
            })
          : "";
      if (word === null) return null;
      result = yield* start(n === 1 ? `${name}-again` : `${name}-again-${n}`, toldOf(died) + (word ? `\n\nThe owner, starting you: ${word}` : ""));
    }
    return result;
  });

// The owner told on the issue and in the watching thread that the run cannot go on by itself (`why`), then asked with
// `choices`, `again` among them unless they are only `stop` (`again`: what it does, as a clause): null to end the run,
// else the owner's reason for going on ("" for none).
const stuck = (name, { runId, cwd, issue, thread, where }, { title, why, again, choices }) =>
  Effect.gen(function* () {
    const ends = choices.some((c) => c.value === "stop")
      ? `, \`'{"choice":"stop"}'\` to end the run.`
      : `. To end the run, cancel it (\`t3 workflow cancel ${runId}\`): its cancel is told where this is.`;
    const signal = (choice) => `\`t3 workflow signal --run ${runId} --wait ${name} '{"choice":"${choice}"}'\``;
    const text =
      `The run ${runId} cannot go on by itself: ${why}\n\n${where}\n\n` +
      `The run waits for the owner's word, the question \`${name}\`: in T3, or ` +
      (again ? `${signal("again")} to ${again}${ends}` : `${signal("stop")} to end the run.`);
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
    const answer = yield* T3.ask(name, { title, kind: "owner", data: { question: text }, choices });
    // A question withdrawn unanswered goes on: the next failure asks again.
    if (Option.isNone(answer)) return "";
    return answer.value.choice === "stop" ? null : (answer.value.reason?.trim() ?? "");
  });

// Body only: a run of another workflow started (`startRun`) and waited for; `{ runId, outcome }`, the outcome
// "timeout" when it has not ended within `timeout`, and the run is then cancelled: whoever goes on with the work starts
// a run of their own. `started` gets the started run's id before the wait. A start that fails is told to the owner
// (`tell` as of `persist`), who starts it again or cancels the run.
export const child = (name, self, workflow, key, input, tell, started = () => Effect.void, timeout = "7 days") =>
  Effect.gen(function* () {
    let runId = null;
    for (let n = 1; runId === null; n++) {
      const tried = yield* T3.step.try(n === 1 ? `${name}/start` : `${name}/start-${n}`, { returns: S.String }, startRun(workflow, key, { ...input, parent: { runId: self, wait: name } }));
      if (tried.outcome === "done") runId = tried.value;
      else
        yield* stuck(`${name}/stuck-${n}`, tell, {
          title: `A run cannot be started · ${workflow}`,
          why: `its run of ${workflow} (key ${key}) cannot be started: ${tried.reason}`,
          again: "start it again, once its cause is fixed",
          choices: [{ value: "again", description: "Start the run again: its cause is fixed." }],
        });
    }
    yield* started(runId);
    const ended = yield* T3.wait(name, { returns: RunEnd, timeout });
    if (Option.isSome(ended)) return { runId, outcome: ended.value.outcome };
    yield* T3.step.try(`${name}/cancel`, { returns: S.Void }, Effect.asVoid(T3.cancel(runId, `the run ${self} waited for it no longer`)));
    return { runId, outcome: "timeout" };
  });
