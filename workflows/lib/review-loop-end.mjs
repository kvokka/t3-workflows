// The end of a run of review-loop.mjs: a summary of the whole task, sent to the thread that started the run, and the
// run's result in the store.
import { oneShot } from "./persist.mjs";
import { SUMMARIZER, SUMMARY_TIMEOUT } from "./sessions.mjs";
import { LoopResult, fill, notify, resultOf, tree } from "./shell.mjs";
import { step } from "./step.mjs";

const { stop } = T3;
const S = Schema;

// `finish` and `end` of a run. `state` gives its task, headline and last result of the CI as they stand when the run
// ends; `history` and `answers` grow in place.
export const ending = ({ input, run, prompts, budget, workspaceOf, history, answers, state }) => {
  // The end of every run: a summary of the whole task, for `thread` and the run's result.
  const finish = (outcome, setup, reviewedHead) =>
    Effect.gen(function* () {
      const { task, headline, lastCi, feedback, score } = state();
      let summary = null;
      let head = reviewedHead ?? null;
      if (setup) {
        if (!head) head = yield* step("end-head", { returns: S.String }, Effect.map(tree(setup.worktree), (at) => at.head));
        const render = (ci) => fill(prompts.summary, {
          outcome,
          ...setup,
          head,
          task,
          answers: answers.join("\n\n") || "(none)",
          history: history.join("\n\n") || "(none)",
          ci,
        });
        const summed = yield* oneShot("summary", {
          project: input.project,
          workspace: workspaceOf(setup),
          model: input.summarizer ?? SUMMARIZER,
          title: `${headline} · summary`,
          timeout: SUMMARY_TIMEOUT,
          brief: yield* budget("summary", render(lastCi), () => render(feedback)),
        });
        summary = summed.outcome === "done" ? summed.value : `(no summary: ${summed.reason})`;
      }
      // Check inside the write step so a resume cannot reuse a journalled tree inspection.
      outcome = yield* step("result", { returns: S.String }, Effect.gen(function* () {
        let disposition = "stopped";
        let verdict = outcome;
        if (reviewedHead) {
          const at = yield* tree(setup.worktree);
          if (at.branch === setup.branch && at.head === reviewedHead && !at.dirty) disposition = "passed";
          else verdict = `not passed: the tree changed after the gate (${setup.branch} ${reviewedHead} to ${at.branch} ${at.head}, ${at.dirty} uncommitted paths)`;
        }
        yield* resultOf(run.id, LoopResult).set({
          disposition, outcome: verdict, worktree: setup?.worktree ?? null, branch: setup?.branch ?? null,
          head, score, summary,
        });
        return verdict;
      }));
      const where = setup ? ` The work is in ${setup.worktree}, on ${setup.branch}, at ${head}.` : "";
      yield* notify("notify", input.thread, `The review-loop run ${run.id} (${headline}) has ended: ${outcome}.${where}\n\n${summary ?? ""}`);
      return { outcome, summary, head };
    });
  const end = (reason, setup) =>
    Effect.flatMap(finish(reason, setup), () =>
      stop(setup ? `${reason}; the work is in ${setup.worktree}, on ${setup.branch}` : reason),
    );
  return { finish, end };
};
