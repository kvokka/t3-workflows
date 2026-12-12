// The end of a run of review-loop.mjs: a summary of the whole task, sent to the thread that started the run, and the
// run's result in the store.
import { SUMMARIZER, SUMMARY_TIMEOUT } from "./sessions.mjs";
import { LoopResult, Tree, fill, notify, resultOf, tree } from "./shell.mjs";
import { step } from "./step.mjs";

const { agent, stop } = T3;
const S = Schema;

// `finish` and `end` of a run. `state` gives its task, headline and last result of the CI as they stand when the run
// ends; `history` and `answers` grow in place.
export const ending = ({ input, run, prompts, keep, workspaceOf, history, answers, state }) => {
  // The end of every run: a summary of the whole task, for `thread` and the run's result.
  const finish = (outcome, setup, disposition = "stopped", score = null, checked = null) =>
    Effect.gen(function* () {
      const { task, headline, lastCi } = state();
      let summary = null;
      let where = "";
      let head = null;
      if (setup) {
        yield* keep("end");
        const at = yield* step("end-tree", { returns: Tree }, tree(setup.worktree));
        if (checked && (at.head !== checked.head || at.dirty !== checked.dirty)) {
          disposition = "stopped";
          outcome = `not passed: the tree changed after the gate (${checked.head} to ${at.head}, ${checked.dirty} to ${at.dirty} uncommitted paths)`;
        }
        head = checked?.head ?? at.head;
        where = ` The work is in ${setup.worktree}, on ${setup.branch}, at ${at.head}.`;
        const summed = yield* agent.try("summary", {
          project: input.project,
          workspace: workspaceOf(setup),
          model: input.summarizer ?? SUMMARIZER,
          title: `${headline} · summary`,
          timeout: SUMMARY_TIMEOUT,
          brief: fill(prompts.summary, {
            outcome,
            ...setup,
            head: at.head,
            task,
            answers: answers.join("\n\n") || "(none)",
            history: history.join("\n\n") || "(none)",
            ci: lastCi,
          }),
        });
        summary = summed.outcome === "done" ? summed.value : `(no summary: ${summed.reason})`;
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
      return { summary, outcome, head };
    });
  const end = (reason, setup) =>
    Effect.flatMap(finish(reason, setup), () =>
      stop(setup ? `${reason}; the work is in ${setup.worktree}, on ${setup.branch}` : reason),
    );
  return { finish, end };
};
