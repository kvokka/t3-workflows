// Summarize the revision the agents saw. Only the final tree check decides the run's status.
import { runLink } from "../engine/links.mjs";
import { notify } from "../engine/notices.mjs";
import { loopSlot } from "../engine/slots.mjs";
import { READ_RETRY, step } from "../engine/step.mjs";
import { fill } from "../engine/text.mjs";
import { inspectPair, pairText } from "../evidence/comparison.mjs";
import { Tree } from "../git/tree.mjs";
import { lastWord, noted, takenOver } from "../runs/checkouts.mjs";
import { asRecorded } from "../runs/ownership.mjs";
import { resultOf } from "../runs/runs.mjs";
import { SUMMARY_TIMEOUT } from "../sessions/limits.mjs";
import { oneShot } from "../sessions/persist.mjs";
import { sessionOf } from "../settings/run.mjs";
import { Kept, keptKey } from "./continue.mjs";
import { lastReview } from "./history.mjs";
import { LoopResult, SummaryResult } from "./schemas.mjs";

const { stop } = T3;

const rounds = (id, history, previous, continued) => {
  if (!continued) return history.join("\n\n") || "(none)";
  const through = previous?.through ?? 0;
  const review = lastReview(history);
  return [
    runLink(continued, "Previous run and original evidence", id),
    previous && previous.run !== continued && runLink(previous.run, "Latest summary", id), previous?.text,
    review >= 0 && review < through && history[review],
    ...history.slice(through),
  ].filter(Boolean).join("\n\n");
};

// The summarizer gets a session only for reports no summary covers yet: a run that added none keeps the summary
// it inherited. Only an epic writes its own final summary, so it alone gets one clean round of short reports as
// they are, in private. Any other reader may publish the summary, and a raw report never stands in for it.
const directReport = ({ parent, continue: continued }, id, history, { coded, review, ciRun }) => {
  const c = coded.value;
  if (!parent?.epic || continued || parent.begun || parent.followUps?.length ||
      coded.name !== "coder-1" || review.name !== "reviewer-1" || ciRun.unreadable ||
      c.question || c.checks?.length || c.requests.length || c.answers?.length || c.resolved?.length ||
      c.process?.length || review.value.process?.length) return null;
  const text = `${runLink(id, "CI and review")} at ${ciRun.head}\n\n${history.join("\n\n")}`;
  return text.length <= 3000 ? text : null;
};

export const ending = ({ input, run, settings, prompts, workspaceOf, history, answers, closed, state }) =>
  (reason, setup, approved, counts) =>
    Effect.gen(function* () {
      // How a loop ends whose issue somebody has closed, whatever it came to: without a summary, which would take another session.
      const ended = setup && (yield* closed("open-end"));
      if (ended) [reason, approved] = [ended, undefined];
      const { at: known, task, program, headline, lastCi, feedback, score, summarized } = state();
      // A session can have ended without a result while nobody could tell what it left. By now it has stopped.
      const behind = () => Effect.flatMap(lastWord(setup.worktree, setup.branch), (word) => takenOver(run.id, setup, word, { anyBranch: true }));
      const left = known ?? (setup && (yield* step("left-behind", { returns: Tree, retry: READ_RETRY }, behind())));
      const reviewedHead = approved?.ciRun.head;
      const direct = approved && directReport(input, run.id, history, approved);
      let summary = null;
      let recorded = left; // the checkout as the run last saw it, undefined where the summary could not say how it left that
      let checkpoint;
      if (setup && !direct && history.length === (summarized?.through ?? 0)) summary = summarized?.text ?? null;
      else if (setup && !direct && !ended) {
        const head = reviewedHead ?? left.head;
        const render = (ci) => fill(prompts.summary, {
          outcome: reviewedHead ? `CI and review covered ${head} (${reason})` : reason,
          ...setup, head, task, program,
          answers: answers.join("\n\n") || "(none)",
          history: rounds(run.id, history, summarized, input.continue),
          ci,
        });
        const summed = yield* loopSlot(oneShot(run.id, "summary", {
          project: input.project,
          workspace: workspaceOf(setup),
          ...sessionOf(settings, "summarizer"), refs: input.parent?.refs,
          title: `${headline} · summary`,
          // What it changes is the work of that session, and what comes later waits for whoever made it.
          checkout: { ...setup, at: left },
          timeout: SUMMARY_TIMEOUT,
          returns: SummaryResult,
          brief: render(lastCi),
          compact: () => render(feedback),
        }));
        summary = summed.outcome === "done" ? summed.value.summary : `(no summary: ${summed.notice})`;
        recorded = summed.left;
        if (summed.outcome === "done") checkpoint = { through: history.length, text: summary, run: run.id };
      }
      const at = setup ? yield* step("end-tree", { returns: Tree, retry: READ_RETRY },
        recorded ? Effect.tap(asRecorded(run.id, setup, recorded), (now) => noted(run.id, setup, now)) : behind()) : null;
      const passed = reviewedHead && at.branch === setup.branch && at.head === reviewedHead && !at.dirty;
      const result = yield* step("result", { returns: LoopResult }, Effect.gen(function* () {
        if (checkpoint) yield* T3.store.entry(keptKey(run.id), Kept).update((saved) => ({ ...saved.value, summarized: checkpoint }));
        // Nobody of the run writes from here on, so a change waits for whoever made it.
        if (passed) yield* asRecorded(run.id, setup, at);
        const pair = passed && approved.comparison;
        if (pair) yield* inspectPair(pair.folder, pair, setup.base, approved.ciRun.head);
        const verdict = {
          disposition: passed ? "passed" : "stopped",
          outcome: passed ? `passed: ${reason}` : !reviewedHead ? reason :
            `not passed: the tree changed after the gate (${setup.branch} ${reviewedHead} to ${at.branch} ${at.head}, ${at.dirty} uncommitted paths)`,
          worktree: setup?.worktree ?? null, branch: at?.branch ?? null, head: at?.head ?? null, ...(recorded && { left: at ?? recorded }),
          ...(pair && { comparison: pair }),
          // A stopped loop can appear verbatim in a public question. Keep raw reports out.
          score, summary: passed && direct ? direct : summary,
        };
        yield* resultOf(run.id, LoopResult).set(verdict);
        return verdict;
      }));
      const where = setup ? ` The work is in ${result.worktree}, on ${result.branch}, at ${result.head}.` : "";
      const message = result.outcome.replace(/\.$/, "") + "." + where;
      const evidence = result.comparison ? `\n\n${pairText(result.comparison)}` : "";
      if (!input.parent) yield* notify("notify", input.thread, run.id, `The review-loop run ${run.id} (${headline}) has ended: ${message}\n\n${result.summary ?? ""}${evidence}`);
      if (result.disposition === "stopped") return yield* stop(message);
      return { ...result, ...counts };
    });
