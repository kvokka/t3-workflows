// Summarize the revision the agents saw. Only the final tree check decides the run's status.
import { lastReview } from "./history.mjs";
import { loopSlot } from "../engine/slots.mjs";
import { oneShot } from "../sessions/persist.mjs";
import { SUMMARIZER, SUMMARY_TIMEOUT } from "../settings/roles.mjs";
import { Kept, keptKey } from "./continue.mjs";
import { LoopResult } from "../runs/results.mjs";
import { fill } from "../sessions/prompts.mjs";
import { resultOf } from "../runs/runs.mjs";
import { notify, runLink, tree } from "../engine/shell.mjs";
import { step } from "../engine/step.mjs";
import { inspectPair, pairText, testedHeads } from "../evidence/comparison.mjs";

const { stop } = T3;
const S = Schema;

const rounds = (history, previous, continued) => {
  if (!continued) return history.join("\n\n") || "(none)";
  const through = previous?.through ?? 0;
  const review = lastReview(history);
  return [
    runLink(continued, "Previous run and original evidence"),
    previous && previous.run !== continued && runLink(previous.run, "Latest summary"), previous?.text,
    review >= 0 && review < through && history[review],
    ...history.slice(through),
  ].filter(Boolean).join("\n\n");
};

// The summarizer gets a session only for reports no summary covers yet: a run that added none keeps the summary
// it inherited. Only an epic writes its own final summary, so it alone gets one clean round of short reports as
// they are, in private. Any other reader may publish the summary, and a raw report never stands in for it.
const directReport = (input, id, history, { coded, review, ciRun }) => {
  const c = coded.value;
  if (!input.epic || !input.waited || input.continue || input.begun || input.followUps?.length || input.summarizer ||
      coded.name !== "coder-1" || review.name !== "reviewer-1" || ciRun.unreadable ||
      c.question || c.checks?.length || c.requests.length || c.answers?.length || c.resolved?.length ||
      c.process?.length || review.value.process?.length) return null;
  const root = input.epic.repo === "root" ? "" : ` with root ${input.epic.rootHead}`;
  const text = `${runLink(id, "CI and review")} at ${ciRun.head}${root}\n\n${history.join("\n\n")}`;
  return text.length <= 3000 ? text : null;
};

export const ending = ({ input, run, prompts, budget, workspaceOf, history, answers, state }) =>
  (reason, setup, approved, counts) =>
    Effect.gen(function* () {
      const { task, program, headline, lastCi, feedback, score, summarized } = state();
      const reviewedHead = approved?.ciRun.head;
      const direct = approved && directReport(input, run.id, history, approved);
      let summary = null;
      let checkpoint;
      if (setup && !direct && history.length === (summarized?.through ?? 0)) summary = summarized?.text ?? null;
      else if (setup && !direct) {
        const head = reviewedHead ?? (yield* step("end-head", { returns: S.String }, Effect.map(tree(setup.worktree), (at) => at.head)));
        const render = (ci) => fill(prompts.summary, {
          outcome: reviewedHead ? `CI and review covered ${head} (${reason})` : reason,
          ...setup, head, task, program,
          answers: answers.join("\n\n") || "(none)",
          history: rounds(history, summarized, input.continue),
          ci,
        });
        const summed = yield* loopSlot(oneShot(run.id, "summary", {
          project: input.project,
          workspace: workspaceOf(setup),
          model: input.summarizer ?? SUMMARIZER,
          title: `${headline} · summary`,
          timeout: SUMMARY_TIMEOUT,
          brief: yield* budget(render(lastCi), () => render(feedback)),
        }));
        summary = summed.outcome === "done" ? summed.value : `(no summary: ${summed.notice})`;
        if (summed.outcome === "done") checkpoint = { through: history.length, text: summary, run: run.id };
      }
      const result = yield* step("result", { returns: LoopResult }, Effect.gen(function* () {
        if (checkpoint) yield* T3.store.entry(keptKey(run.id), Kept).update((saved) => ({ ...saved.value, summarized: checkpoint }));
        const at = setup ? yield* tree(setup.worktree) : null;
        const passed = reviewedHead && at.branch === setup.branch && at.head === reviewedHead && !at.dirty;
        const pair = passed && approved.comparison;
        if (pair) yield* inspectPair(pair.folder, pair, setup.base, ...testedHeads(approved.ciRun));
        const rootHead = input.epic && input.epic.repo !== "root" ? input.epic.rootHead : setup?.shared?.head;
        const verdict = {
          disposition: passed ? "passed" : "stopped",
          outcome: passed ? `passed: ${reason}` : !reviewedHead ? reason :
            `not passed: the tree changed after the gate (${setup.branch} ${reviewedHead} to ${at.branch} ${at.head}, ${at.dirty} uncommitted paths)`,
          worktree: setup?.worktree ?? null, branch: at?.branch ?? null, head: at?.head ?? null,
          ...(passed && rootHead && { rootHead }),
          ...(pair && { comparison: pair }),
          // A stopped loop can appear verbatim in a public question. Keep raw reports out.
          score, summary: passed && direct ? direct : summary,
        };
        yield* resultOf(run.id, LoopResult).set(verdict);
        return verdict;
      }));
      const where = setup ? ` The work is in ${result.worktree}, on ${result.branch}, at ${result.head}.` : "";
      const message = result.outcome + "." + where;
      const evidence = result.comparison ? `\n\n${pairText(result.comparison)}` : "";
      yield* notify("notify", input.thread, run.id, `The review-loop run ${run.id} (${headline}) has ended: ${message}\n\n${result.summary ?? ""}${evidence}`);
      if (result.disposition === "stopped") return yield* stop(message);
      return { ...result, ...counts };
    });
