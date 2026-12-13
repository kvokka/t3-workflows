// The end of a run of review-loop.mjs: a summary of the whole task, sent to the thread that started the run, and the
// run's result in the store.
import { oneShot } from "./persist.mjs";
import { SUMMARIZER, SUMMARY_TIMEOUT } from "./sessions.mjs";
import { LoopResult, Tree, fill, notify, resultOf, tree } from "./shell.mjs";
import { step } from "./step.mjs";

const { stop } = T3;
const S = Schema;

// `finish` and `end` of a run. `state` gives its task, headline and last result of the CI as they stand when the run
// ends; `history` and `answers` grow in place.
export const ending = ({ input, run, prompts, budget, keep, workspaceOf, history, answers, state }) => {
  // The end of every run: a summary of the whole task, for `thread` and the run's result.
  const finish = (outcome, setup, reviewedHead) =>
    Effect.gen(function* () {
      const { task, headline, lastCi, feedback, score } = state();
      let summary = null;
      let where = "";
      let head = null;
      let disposition = "stopped";
      if (setup) {
        yield* keep("end");
        const at = yield* step("end-tree", { returns: Tree }, tree(setup.worktree));
        head = reviewedHead ?? at.head;
        if (reviewedHead) {
          if (at.head === reviewedHead && !at.dirty) disposition = "passed";
          else outcome = `not passed: the tree changed after the gate (${reviewedHead} to ${at.head}, ${at.dirty} uncommitted paths)`;
        }
        where = ` The work is in ${setup.worktree}, on ${setup.branch}, at ${at.head}.`;
        const render = (ci) => fill(prompts.summary, {
          outcome,
          ...setup,
          head,
          task,
          answers: answers.join("\n\n") || "(none)",
          history: history.join("\n\n") || "(none)",
          ci,
        });
        const summed = yield* oneShot(run.id, "summary", {
          project: input.project,
          workspace: workspaceOf(setup),
          model: input.summarizer ?? SUMMARIZER,
          title: `${headline} · summary`,
          timeout: SUMMARY_TIMEOUT,
          brief: yield* budget("summary", render(lastCi), () => render(feedback)),
        });
        summary = summed.outcome === "done" ? summed.value : `(no summary: ${summed.notice})`;
      }
      // shortcut: T3 tells no thread that a run it started has ended, so the run writes to it itself; drop this
      // step once T3 does.
      yield* notify("notify", input.thread, `The review-loop run ${run.id} (${headline}) has ended: ${outcome}.${where}\n\n${summary ?? ""}`);
      yield* step(
        "result",
        { returns: S.Void },
        Effect.asVoid(
          resultOf(run.id, LoopResult).set({
            disposition,
            outcome,
            worktree: setup?.worktree ?? null,
            branch: setup?.branch ?? null,
            head,
            score,
            summary,
          }),
        ),
      );
      return { outcome, summary, head };
    });
  const end = (reason, setup) =>
    Effect.flatMap(finish(reason, setup), () =>
      stop(setup ? `${reason}; the work is in ${setup.worktree}, on ${setup.branch}` : reason),
    );
  return { finish, end };
};
