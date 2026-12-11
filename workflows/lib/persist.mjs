// What keeps a run from stopping silently where it cannot go on by itself: T3 tells no one of a paused run, nor of a
// question a run waits on. The engine starts an agent session that died once more by itself with the same brief, and a
// plain `agent` that dies again pauses the run without a word to anyone. So a workflow starts its sessions through
// `persist`: the next session is told why the last one died, and when that one dies too, the owner is told on the
// issue and in the thread that watches the run, and asked. A session that T3 refuses to start, its brief too large, is
// not started again with the same brief: the owner is told and asked at once.
import { homedir } from "node:os";
import { questions } from "./github.mjs";
import { exec } from "./shell.mjs";
import { step } from "./step.mjs";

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
      const died = yield* step(`${name}/died-${n}`, { returns: S.String }, deathOf(result));
      const word = tooLarge(result.reason)
        ? yield* stuck(`${name}/too-large-${n}`, tell, {
            title: `A brief is too large · ${tell.who}`,
            decide: `End the run: ${tell.who} cannot be started`,
            why: "its brief is over T3's limit of size, and T3 refuses the same brief each time. A new run needs a shorter task.",
            fact: `What T3 said: ${result.reason}`,
            choices: [{ value: "stop", description: "End the run. The branch keeps the work." }],
          })
        : n > 1
          ? yield* stuck(`${name}/stuck-${n - 1}`, tell, {
              title: `A session died twice · ${tell.who}`,
              decide: `Start ${tell.who} again, or end the run?`,
              why:
                "its session died twice in a row, so the run does not try by itself. A cause outside the run (a provider's limit, " +
                "a login) is yours to repair before you answer `again`.",
              fact: `## How the last one died\n\n${died}`,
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

// The owner told on the issue and in the watching thread that the run cannot go on by itself, then asked: null to end
// the run, else the owner's reason for going on ("" for none).
const stuck = (name, { runId, cwd, issue, thread, where }, { fact, ...question }) =>
  Effect.gen(function* () {
    const answer = yield* questions(cwd, issue, runId, { thread })(name, { ...question, kind: "stuck", facts: [fact, `## Where the work is\n\n${where}`] });
    // A question withdrawn unanswered goes on: the next failure asks again.
    if (Option.isNone(answer)) return "";
    return answer.value.choice === "stop" ? null : (answer.value.reason?.trim() ?? "");
  });
