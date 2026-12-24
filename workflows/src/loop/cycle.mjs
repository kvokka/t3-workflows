// The CI phase of a round of review-loop.mjs: the full CI of the coder's candidate or the green one it confirms, the
// checks the coder asked for, and what the result means for the round.
import { ciSlot } from "../engine/slots.mjs";
import { live } from "../engine/live.mjs";
import { onBranch } from "../runs/ownership.mjs";
import { Checked, Ci, Gate, checksOf, ciOf, ciOfProject, failureKey, minutes } from "../ci/ci.mjs";
import { Tree, tree } from "../engine/shell.mjs";
import { READ_RETRY, step } from "../engine/step.mjs";

const S = Schema;

const label = (text, full) => full || text.length <= 200 ? text : `${text.slice(0, 200)}…`;
const elapsed = ({ seconds }) => `${minutes(seconds)} total including lock waits`;
const ciText = (r, budgets, full) =>
  `${r.phase} \`${label(r.phase === "ci-fix" ? r.fix : r.ci, full)}\` exited ${r.code} after ${elapsed(r)} (command limit ${minutes(budgets.ci)}), at ${r.head}, with ` +
  `${r.dirty} uncommitted paths.` + (r.rootHead ? ` Root: ${r.rootHead}.` : "") +
  (r.stable ? "" : " No stable clean revision.") +
  (r.phase === "ci-fix" ? " The fix phase failed before full CI." : "") +
  (r.timedOut ? " The workflow stopped it at its budget. Tests it did not reach have no result." : "") +
  ` Log in \`${r.log}\`.` +
  (full || r.unreadable ? label(r.excerpt, full) : "") +
  r.previous.map((p) =>
    `\n\nci-fix at ${p.head} exited ${p.code} after ${elapsed(p)}. Log in \`${p.log}\`.`,
  ).join("");
const checksText = (round, ran, full) => {
  const skipped = full ? -1 : ran.findIndex((r) => r.skipped);
  const shown = skipped < 0 ? ran : ran.slice(0, skipped + 1);
  return `\n\n## Checks requested by the coder of round ${round}` +
    shown.map((r) =>
      `\n\n### \`${label(r.command, full)}\` — ${label(r.why, full)}\n\n` +
      (r.skipped ? `Skipped: ${r.skipped}.` :
        `At ${r.head}${r.stable ? "" : " (tree dirty or changed)"}, exit ${r.code} after ${elapsed(r)}` +
        `${r.timedOut ? " (stopped at its budget)" : ""}. Log in \`${r.log}\`.` + (full || r.unreadable ? label(r.excerpt, full) : "")),
    ).join("") + (shown.length < ran.length ? ` Another ${ran.length - shown.length} skipped for the same reason.` : "");
};

// What a run knows of its CI. The phase writes it and the loop reads it. The loop itself sets only what a run starts
// with (its command, what it inherits) and `green`, when a green candidate goes back to its coder without a review.
export const ciState = () => ({
  tested: 0, // the full CI cycles spent
  command: "", // the CI command the coder is told
  lastCi: "(the full CI did not run)", // the last result of the full CI, for the summary
  feedback: "", // the same with a bounded diagnostic, for the next coder
  error: "", // the diagnostic of a red CI, for the hints
  green: null, // CI feedback the next coder can confirm without touching the tested commit
  feedbackCycle: 0, // the cycle whose green result the coder asked to see again
  failure: undefined, // the last failure, to tell a repeated one
});

// One result per round: `green` with the `ciRun` the review is for, `again` when the coder goes on (`returned` says
// why), `exhausted` at the CI limit, `stalled` with `why`, and `stopped` with a `reason` that ends the run as it is.
export const ciPhase = (ci, round, c, { input, setup, budgets, fixed, ciCycles, logs, evidence, keep, retitle }) =>
  Effect.gen(function* () {
    // Check the candidate's gate even for a confirmation. A review always sends work back through CI.
    const gate = input.ci ? fixed
      : yield* step.try(`gate-${round}`, { returns: Gate, retry: READ_RETRY }, ciOfProject(setup.worktree));
    let ciRun = null;
    if (ci.green) {
      const now = yield* step(`confirm-${round}`, { returns: Tree, retry: READ_RETRY }, tree(setup.worktree));
      if (now.branch !== setup.branch) return { outcome: "stopped", reason: `Expected ${setup.branch}, found ${now.branch || "detached HEAD"}.` };
      if (now.head === ci.green.head && !now.dirty && gate.outcome === "done" && gate.value.ci === ci.green.ci && gate.value.fix === ci.green.fix)
        ciRun = ci.green;
    }
    ci.green = null;
    if (!ciRun) {
      if (ci.tested === ciCycles)
        return { outcome: "exhausted", returned: gate.outcome === "failed" ? gate.reason : "The coder needs another full CI cycle." };
      ci.tested++;
      yield* retitle();
      if (gate.outcome === "failed") {
        ci.error = ci.lastCi = ci.feedback = gate.reason;
        yield* keep(`gate-${round}`);
        if (ci.tested === ciCycles) return { outcome: "exhausted", returned: gate.reason };
        const at = yield* step(`gate-tree-${round}`, { returns: Tree, retry: READ_RETRY }, onBranch(setup));
        const next = JSON.stringify(["gate", at.head, at.dirty, gate.reason]);
        if (ci.failure === next) return { outcome: "stalled", why: `The gate could not be read twice at ${at.head}` };
        ci.failure = next;
        return { outcome: "again", returned: gate.reason };
      }
      ciRun = yield* ciSlot(live(
        `ci-${round}`,
        { returns: Ci },
        (prints) => ciOf(round, { ...gate.value, project: !input.ci, epic: input.epic, logs, setup, budgets, prints }),
      ));
      ci.command = ciRun.ci;
      ci.lastCi = ciText(ciRun, budgets, true);
      evidence.push(`Round ${round}. ${ciText(ciRun, budgets, false)}`);
      ci.error = ciRun.code || ciRun.timedOut || !ciRun.stable ? ciRun.excerpt : "";
    } else {
      if (c.status === "ci") {
        if (ci.feedbackCycle === ci.tested) return { outcome: "stalled", why: `Repeated requests for green CI at ${ciRun.head}` };
        ci.feedbackCycle = ci.tested;
      }
      evidence[evidence.length - 1] += `\n\nThis CI result was confirmed in round ${round}.`;
    }
    ci.feedback = evidence.at(-1);
    if (ciRun.excerpt && !ciRun.unreadable) {
      const excerpt = ciRun.excerpt;
      ci.feedback += "\n" + (excerpt.length <= 2000 ? excerpt : excerpt.slice(0, 500) + "\n…\n" + excerpt.slice(-1500));
    }
    // A requested check can take an hour. Even cancellation there must leave the CI result.
    yield* keep(`ci-${round}`);
    const runs = c.checks ?? [];
    if (runs.length) {
      const checked = yield* ciSlot(live(
        `checks-${round}`,
        { returns: S.Array(Checked) },
        (prints) => checksOf(round, runs, { epic: input.epic, logs, setup, prints }),
      ));
      ci.lastCi += checksText(round, checked, true);
      const links = checksText(round, checked, false);
      evidence[evidence.length - 1] += links;
      ci.feedback += links;
    }
    const ready = yield* step(`ready-${round}`, { returns: Tree, retry: READ_RETRY }, onBranch(setup));
    const changed = ready.head !== ciRun.head || ready.dirty;
    if (changed) {
      const state = `\nAfter checks: ${ready.head}, ${ready.dirty} uncommitted paths.`;
      ci.lastCi += state;
      ci.feedback += state;
    }
    if (runs.length || changed) yield* keep(`checks-${round}`);
    if (ciRun.code !== 0 || ciRun.timedOut || !ciRun.stable || changed) {
      const returned = ciRun.phase === "ci-fix" ? "Automatic lint fixes failed. Inspect the cause and the remaining diff."
        : ciRun.code !== 0 || ciRun.timedOut
          ? "The full CI is red. Fix its cause before review."
          : "CI needs a clean tree on the same commit from start to review. Check the worktree and commit your work.";
      const next = failureKey(ciRun, ready);
      if (ci.failure === next) {
        const why = ciRun.timedOut ? "timeout" : ciRun.code ? `exit ${ciRun.code}` : "unstable tree";
        return { outcome: "stalled", why: `Same ${ciRun.phase} failure twice at ${ciRun.head} (${why})` };
      }
      ci.failure = next;
      if (ci.tested === ciCycles) return { outcome: "exhausted", returned };
      return { outcome: "again", returned: returned + " Only one retry is available for the same failure on this candidate." };
    }
    ci.failure = undefined;
    if (c.status === "done") return { outcome: "green", ciRun };
    ci.green = ciRun;
    return {
      outcome: "again",
      returned: "Full CI passed. Finish the task and confirm readiness with done. The same clean commit and gate keep this result." +
        (ci.feedbackCycle === ci.tested ? " Another ci request without changes stops this loop." : ""),
    };
  });
