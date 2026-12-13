// Summarize the revision the agents saw. Only the final tree check decides the run's status.
import { oneShot } from "./persist.mjs";
import { SUMMARIZER, SUMMARY_TIMEOUT } from "./sessions.mjs";
import { Kept, keptKey } from "./review-loop-continue.mjs";
import { LoopResult, fill, notify, resultOf, runLink, tree } from "./shell.mjs";
import { step } from "./step.mjs";

const { stop } = T3;
const S = Schema;

const rounds = (history, previous, continued) => {
  if (!continued) return history.join("\n\n") || "(none)";
  const through = previous?.through ?? 0;
  const review = history.findLastIndex((line) => /^### Round \d+, review:/.test(line));
  return [
    runLink(continued, "Previous run and original evidence"),
    previous && previous.run !== continued && runLink(previous.run, "Latest summary"), previous?.text,
    review >= 0 && review < through && history[review],
    ...history.slice(through),
  ].filter(Boolean).join("\n\n");
};

export const ending = ({ input, run, prompts, budget, workspaceOf, history, answers, state }) =>
  (reason, setup, reviewedHead, counts) =>
    Effect.gen(function* () {
      const { task, program, headline, lastCi, feedback, score, summarized } = state();
      let summary = null;
      let checkpoint;
      if (setup) {
        const head = reviewedHead ?? (yield* step("end-head", { returns: S.String }, Effect.map(tree(setup.worktree), (at) => at.head)));
        const render = (ci) => fill(prompts.summary, {
          outcome: reviewedHead ? `CI and review covered ${head} (${reason})` : reason,
          ...setup, head, task, program,
          answers: answers.join("\n\n") || "(none)",
          history: rounds(history, summarized, input.continue),
          ci,
        });
        const summed = yield* oneShot(run.id, "summary", {
          project: input.project,
          workspace: workspaceOf(setup),
          model: input.summarizer ?? SUMMARIZER,
          title: `${headline} · summary`,
          timeout: SUMMARY_TIMEOUT,
          brief: yield* budget(render(lastCi), () => render(feedback)),
        });
        summary = summed.outcome === "done" ? summed.value : `(no summary: ${summed.notice})`;
        if (summed.outcome === "done") checkpoint = { through: history.length, text: summary, run: run.id };
      }
      const result = yield* step("result", { returns: LoopResult }, Effect.gen(function* () {
        if (checkpoint) yield* T3.store.entry(keptKey(run.id), Kept).update((saved) => ({ ...saved.value, summarized: checkpoint }));
        const at = setup ? yield* tree(setup.worktree) : null;
        const passed = reviewedHead && at.branch === setup.branch && at.head === reviewedHead && !at.dirty;
        const rootHead = input.epic && input.epic.repo !== "root" ? input.epic.rootHead : setup?.shared?.head;
        const verdict = {
          disposition: passed ? "passed" : "stopped",
          outcome: passed ? `passed: ${reason}` : !reviewedHead ? reason :
            `not passed: the tree changed after the gate (${setup.branch} ${reviewedHead} to ${at.branch} ${at.head}, ${at.dirty} uncommitted paths)`,
          worktree: setup?.worktree ?? null, branch: at?.branch ?? null, head: at?.head ?? null,
          ...(passed && rootHead && { rootHead }),
          score, summary,
        };
        yield* resultOf(run.id, LoopResult).set(verdict);
        return verdict;
      }));
      const where = setup ? ` The work is in ${result.worktree}, on ${result.branch}, at ${result.head}.` : "";
      const message = result.outcome + "." + where;
      yield* notify("notify", input.thread, run.id, `The review-loop run ${run.id} (${headline}) has ended: ${message}\n\n${result.summary ?? ""}`);
      if (result.disposition === "stopped") return yield* stop(message);
      return { ...result, ...counts };
    });
