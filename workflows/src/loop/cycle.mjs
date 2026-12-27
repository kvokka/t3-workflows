// The CI phase of a round: the full CI of the coder's candidate or the green one it confirms, the
// checks the coder asked for, and what the result means for the round.
import { checksOf, Ci, ciOf, failureKey, Gate, gateOf, minutes } from "../ci/ci.mjs";
import { live } from "../engine/live.mjs";
import { ciSlot } from "../engine/slots.mjs";
import { READ_RETRY, step } from "../engine/step.mjs";
import { Tree } from "../git/tree.mjs";
import { asRecorded, belowBase, rebasing, whileThere } from "../runs/ownership.mjs";

const S = Schema;

const label = (text, full) => full || text.length <= 200 ? text : `${text.slice(0, 200)}…`;
const elapsed = ({ seconds }) => `${minutes(seconds)} total including lock waits`;
const ciText = (r, budgets, full) =>
  `CI \`${label(r.ci, full)}\` exited ${r.code} after ${elapsed(r)} (command limit ${minutes(budgets.ci)}), at ${r.head}, with ` +
  `${r.dirty} uncommitted paths.` +
  (r.stable ? "" : " No stable clean revision.") +
  (r.timedOut ? " The workflow stopped it at its budget. Tests it did not reach have no result." : "") +
  ` Log in \`${r.log}\`.` +
  (full || r.unreadable ? label(r.excerpt, full) : "");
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
  budgets: null, // those of the first commit of the run that has some
  lastCi: "(the full CI did not run)", // the last result of the full CI, for the summary
  feedback: "", // the same with a bounded diagnostic, for the next coder
  error: "", // the diagnostic of a red CI, for the hints
  green: null, // CI feedback the next coder can confirm without touching the tested commit
  feedbackCycle: 0, // the cycle whose green result the coder asked to see again
  failure: undefined, // the last failure, to tell a repeated one
});

// `problem`: why nobody could review or continue that.
const At = S.Struct({ at: Tree, problem: S.optional(S.String) });
// What the coder of a round left, `at`, before anything else begins there. It has to be on the branch of the run and on top of its base. A coder that
// `asks` can be in the middle of a rebase, which the next one goes on with.
export const candidateOf = (round, { run, setup, at, asks }) => step(`candidate-${round}`, { returns: At, retry: READ_RETRY }, Effect.gen(function* () {
  const now = yield* asRecorded(run.id, setup, at);
  if (asks && now.branch !== setup.branch && (yield* rebasing(setup.worktree, setup.branch))) return { at: now };
  const problem = now.branch !== setup.branch ? `Expected ${setup.branch}, found ${now.branch}` : yield* belowBase(setup, now.head);
  return { at: now, ...(problem && { problem }) };
}));

// One result per round: `green` with the `ciRun` the review is for, or `again` when the coder goes on (`returned` says
// why). Else `exhausted` at the CI limit, `stalled` with `why`, and `stopped` with a `reason` that ends the run as it is.
// `at`: the worktree as the coder left it, and in the result as the scripts of the phase did.
export const ciPhase = (ci, round, c, { input, run, setup, at, ciCycles, logs, evidence, keep, retitle, endIfClosed }) =>
  Effect.gen(function* () {
    // Check the candidate's gate even for a confirmation. A review always sends work back through CI.
    const gate = yield* step.try(`gate-${round}`, { returns: Gate, retry: READ_RETRY, asks: true },
      whileThere(asRecorded(run.id, setup, at), gateOf(setup.worktree, at.head, input.ci)));
    if (gate.outcome === "done") ci.budgets ??= gate.value.budgets;
    const { budgets } = ci;
    const confirms = ci.green && at.head === ci.green.head && !at.dirty && gate.outcome === "done" && gate.value.ci === ci.green.ci;
    let ciRun = confirms ? ci.green : null;
    ci.green = null;
    if (!ciRun) {
      if (ci.tested === ciCycles)
        return { outcome: "exhausted", at, returned: gate.outcome === "failed" ? gate.reason : "The coder needs another full CI cycle." };
      ci.tested++;
      yield* retitle();
      if (gate.outcome === "failed") {
        ci.error = ci.lastCi = ci.feedback = gate.reason;
        at = yield* step(`gate-tree-${round}`, { returns: Tree, retry: READ_RETRY }, asRecorded(run.id, setup, at));
        yield* keep(`gate-${round}`);
        if (ci.tested === ciCycles) return { outcome: "exhausted", at, returned: gate.reason };
        const next = JSON.stringify(["gate", at.head, at.dirty, gate.reason]);
        if (ci.failure === next) return { outcome: "stalled", at, why: `The gate could not be read twice at ${at.head}` };
        ci.failure = next;
        return { outcome: "again", at, returned: gate.reason };
      }
      ciRun = yield* ciSlot(live(
        `ci-${round}`,
        { returns: Ci },
        (prints) => ciOf(round, { ci: gate.value.ci, project: !input.ci, logs, setup, run: run.id, at, budgets, prints }),
      ));
      at = ciRun.left;
      ci.command = ciRun.ci;
      ci.lastCi = ciText(ciRun, budgets, true);
      evidence.push(`Round ${round}. ${ciText(ciRun, budgets, false)}`);
      ci.error = ciRun.code || ciRun.timedOut || !ciRun.stable ? ciRun.excerpt : "";
    } else {
      if (c.status === "ci") {
        if (ci.feedbackCycle === ci.tested) return { outcome: "stalled", at, why: `Repeated requests for green CI at ${ciRun.head}` };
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
      yield* endIfClosed(`open-checks-${round}`, at);
      const { lastCi, feedback } = ci, tested = evidence.at(-1);
      const tell = (checked) => {
        const links = checksText(round, checked, false);
        evidence[evidence.length - 1] = tested + links;
        Object.assign(ci, { lastCi: lastCi + checksText(round, checked, true), feedback: feedback + links });
      };
      const checked = yield* ciSlot(checksOf(round, runs, { logs, setup, run: run.id, at, head: ciRun.head, each: (sofar) => {
        tell(sofar);
        return keep(`check-${round}-${sofar.length}`);
      } }));
      at = checked.findLast((check) => check.left)?.left ?? at;
      tell(checked);
    }
    // The next coder gets what the scripts left as its own work, and nothing that came later.
    const ready = yield* step(`ready-${round}`, { returns: Tree, retry: READ_RETRY }, asRecorded(run.id, setup, at));
    // A script can take commits away.
    const problem = ready.head !== ciRun.head && (yield* step(`base-${round}`, { returns: S.NullOr(S.String), retry: READ_RETRY }, belowBase(setup, ready.head)));
    if (problem) return { outcome: "stopped", at: ready, reason: `not passed: ${problem}` };
    const astray = ready.branch !== setup.branch;
    const changed = ready.head !== ciRun.head || ready.dirty || astray;
    at = ready;
    if (changed) {
      const state = `\nAfter checks: ${ready.head}${astray ? ` on ${ready.branch}, and the work belongs on ${setup.branch}` : ""}, ${ready.dirty} uncommitted paths.`;
      ci.lastCi += state;
      ci.feedback += state;
    }
    if (runs.length || changed) yield* keep(`checks-${round}`);
    if (ciRun.code !== 0 || ciRun.timedOut || !ciRun.stable || changed) {
      const returned = ciRun.code !== 0 || ciRun.timedOut
        ? "The full CI is red. Fix its cause before review."
        : "CI needs a clean tree on the same commit from start to review. Check the worktree and commit your work.";
      const next = failureKey(ciRun, ready);
      if (ci.failure === next) {
        const why = ciRun.timedOut ? "timeout" : ciRun.code ? `exit ${ciRun.code}` : "unstable tree";
        return { outcome: "stalled", at, why: `Same CI failure twice at ${ciRun.head} (${why})` };
      }
      ci.failure = next;
      if (ci.tested === ciCycles) return { outcome: "exhausted", at, returned };
      return { outcome: "again", at, returned: returned + " Only one retry is available for the same failure on this candidate." };
    }
    ci.failure = undefined;
    if (c.status === "done") return { outcome: "green", at, ciRun };
    ci.green = ciRun;
    return {
      outcome: "again",
      at,
      returned: "Full CI passed. Finish the task and confirm readiness with done. The same clean commit and gate keep this result." +
        (ci.feedbackCycle === ci.tested ? " Another ci request without changes stops this loop." : ""),
    };
  });
