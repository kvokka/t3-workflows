// QA of an epic and its triage: the stack started from the worktrees, a session that reports what it shows for the
// plan's criteria, and the architect, who finds the cause and sends each defect to the repository that owes it.
import { join } from "node:path";
import { fill } from "./shell.mjs";
import { FOLLOW_ROUNDS, QA, QUIET, SESSION_TIMEOUT, STARTS, Triage, Verdict } from "./epic-schema.mjs";

const { agent, title } = T3;

const fixLines = (waves) =>
  waves.map((tasks, w) => `## Wave ${w + 1}\n\n${tasks.map((t) => `### \`${t.repo}\`\n${t.task}`).join("\n\n")}`).join("\n\n");

// QA's limit of time and what it never waits for, after its prompt and not in it: a run on an older version of this
// file reads the newer prompt, and a value the prompt named that this file did not give would fail it.
const qaTime =
  `\n\n## Your time\n\nThis session ends ${SESSION_TIMEOUT} after its start, whatever it has done: a result not ` +
  "submitted by then is lost, and the run goes on without it. Never wait in real time for a timer of the system (an " +
  "expiry, a scheduled pass, an idle scale-down, a retry, a token running out): the acceptance tests hold what " +
  "happens when one fires, on a clock they move. Read that the timer is set, start by hand the pass it would start " +
  "where the system has a way to, or leave that part `unverified`, saying so.";

// `findings` holds what QA and the architect found, for the summary: QA writes it.
export const qaOf = (ctx) =>
  Effect.gen(function* () {
    const { input, task, headline, architect, prompts, cycles, criteria, evidence, inRoot, repos, places, last, working, up, down, stack, wave, reconcile, finish, findings, log } = ctx;
    // `turn` names the steps, `cycle` counts the runs of QA: a start that fails goes to a triage and its fixes like a
    // failed run of QA, and takes none, STARTS times at most.
    for (let turn = 1, cycle = 1, starts = 0; cycle <= cycles; turn++) {
      yield* title(`QA ${cycle}/${cycles} · ${headline}`);
      findings.cause = "";
      const started = yield* stack(`stack-up-${turn}`, up);
      const counted = started.code === 0 || ++starts > STARTS;
      let found = `The stack did not start: \`${up}\` exited ${started.code}. The end of its output:\n${started.tail}`;
      if (started.code === 0) {
        const judged = yield* agent.try(`qa-${cycle}`, {
          project: input.root,
          workspace: inRoot,
          model: input.qa ?? QA,
          title: `${headline} · QA ${cycle}`,
          timeout: SESSION_TIMEOUT,
          quiet: QUIET,
          returns: Verdict,
          brief: fill(prompts.qa, { task, criteria, stack: started.tail, evidence: join(evidence, `qa-${cycle}`), quiet: QUIET }) + qaTime,
        });
        if (judged.outcome === "done") {
          const v = judged.value;
          found = `QA ${cycle}: ${v.verdict}\n\n${v.criteria.map((c) => `- ${c.state}: ${c.criterion} (${c.evidence})`).join("\n")}\n\n${v.report}`;
          findings.verdict = found;
          if (v.verdict === "pass") {
            if (down) yield* stack(`stack-down-${turn}`, down);
            log.push(`# ${found}`);
            return yield* finish("passed", `QA passed in its run ${cycle}`);
          }
        } else found = `QA ${cycle} gave no verdict: ${judged.reason}`;
      }
      findings.verdict = found;
      log.push(`# ${found}`);
      // Something went wrong: the stack stays up and goes to the architect, who finds the cause on it. Also after the
      // last run of QA, where no fix follows: the run then ends with causes and the fixes to make, not with what a
      // user saw alone.
      const final = counted && cycle === cycles;
      const sorted = yield* agent.try(`triage-${turn}`, {
        project: input.root,
        workspace: inRoot,
        model: architect,
        title: `${headline} · triage ${turn}`,
        timeout: SESSION_TIMEOUT,
        quiet: QUIET,
        returns: Triage,
        brief: fill(prompts.triage, {
          task,
          criteria,
          found,
          stack: started.tail,
          evidence: join(evidence, `qa-${cycle}`),
          next: final
            ? "This was the last run of QA of this epic: no loop runs your waves. They go, with your note, to the owner " +
              "and to whoever goes on with the work, who start from what you found instead of from what a user saw."
            : "The loops run your waves next, and then QA reports again on a new start of the system.",
          log: log.join("\n\n"),
          repos: working.map((repo) => `- \`${repo}\` (${repos[repo].about}): \`${places[repo].path}\``).join("\n"),
          quiet: QUIET,
        }),
      });
      if (down) yield* stack(`stack-down-${turn}`, down);
      const triage = sorted.outcome === "done" ? sorted.value : { waves: [], note: `(no triage: ${sorted.reason})` };
      const named = triage.waves
        .map((tasks) => tasks.filter((t) => working.includes(t.repo) && last[t.repo]?.runId))
        .filter((tasks) => tasks.length > 0);
      findings.cause = triage.note;
      log.push(`# The triage of QA ${cycle}\n\n${triage.note}`);
      if (final) {
        if (named.length > 0) {
          findings.cause += `\n\n${fixLines(named)}`;
          log.push(`# The fixes the triage names, not run: no run of QA is left\n\n${fixLines(named)}`);
        }
        break;
      }
      // Nothing a repository could fix: another run of QA would find the same.
      if (named.length === 0)
        return yield* finish(
          "failed",
          `${started.code === 0 ? `QA did not pass in its run ${cycle}` : "the system did not start"}, and the triage names no fix for a repository`,
        );
      for (const [w, tasks] of named.entries())
        yield* wave(`fix-${turn}-${w + 1}`, Object.fromEntries(tasks.map((t) => [t.repo, t.task])), FOLLOW_ROUNDS);
      yield* reconcile(`fix-${turn}`);
      if (counted) cycle++;
    }
    return yield* finish("failed", `QA did not pass in ${cycles} runs`);
  });
