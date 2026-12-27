// What the planning of an epic and of a program's milestone share: the architect's thread, the turns of a plan, the
// rounds of its review and the questions to the owner. `opening` and `session` are what a new session starts with.
import { FAN_OUT } from "../engine/slots.mjs";
import { bullets } from "../engine/text.mjs";
import { attempt } from "../sessions/brief.mjs";
import { Findings, findingsText, repliesText, validFindings, weighing } from "../sessions/findings.mjs";
import { QUIET, REVIEW_TIMEOUT, SESSION_TIMEOUT } from "../sessions/limits.mjs";
import { checkTurn, persist, publicFailure } from "../sessions/persist.mjs";

const S = Schema;

export const PLAN_REVIEWS = 2; // rounds of review a draft gets at most, each with a blocking finding followed by a session of the architect
const PlanReview = S.Struct({ findings: Findings }).check(S.makeFilter(validFindings));

export const UNREVIEWED = { findings: [], missing: [] };

// Every draft can answer the last review, including a clarification or an invalid draft.
// A fresh review replaces this state. Only an explicit [] withdraws a refusal between drafts.
const answered = (found, draft) => draft.replies === undefined ? found : { ...found, replies: draft.replies };
const resolved = ({ findings, missing }) => ({ findings: findings.filter((f) => f.weight !== "blocking"), missing });

// Never collect a reply that needs another draft when the architect cannot take another turn.
export const planQuestion = ({ turn, limit, open, subject, found, approve, about, plan, stop }) => {
  const canRevise = turn < limit;
  const end = { value: "stop", description: stop };
  if (open) {
    if (!canRevise) return { stop: "The architect needs a decision but has no planning turn left. See the last draft in T3." };
    return {
      title: "Question of the architect",
      kind: "question",
      decide: `The architect of ${subject} needs your decision`,
      why: "the plan depends on it and no repository can settle it. Nothing is built until you answer.",
      facts: [open],
      choices: [
        { value: "answer", description: "Give your answer in the reason. The architect plans again with it.", requireReason: true },
        end,
      ],
    };
  }
  const { replies } = found;
  const blocking = weighing(found.findings, "blocking");
  const disputed = blocking.length > 0 && replies?.length > 0;
  if (!disputed && !approve) return null;
  const last = canRevise ? [] : ["This is the last planning turn. To change the plan, stop and restart with your directions."];
  return {
    kind: "plan",
    ...(disputed
      ? {
          title: "The architect and the plan's reviewers disagree",
          decide: "Who is right in what is disputed below: the architect, or the reviewers?",
          why:
            "the reviewers hold that the work would be wrong, unsafe or impossible as it is planned. The architect refuses " +
            "to change that, and the plan gets no further review. Nothing is built until you answer.",
          facts: [about, `## What is disputed, as the architect puts it\n\n${repliesText(replies)}`, ...last],
          folded: { "The blocking findings in the reviewers' words, those the architect took among them": bullets(blocking), "The whole plan": plan },
        }
      : {
          title: "A plan to approve",
          decide: "Is this what is to be built?",
          why: "the run was started to have each plan approved (`approvePlan`). Nothing is built until you answer.",
          facts: [about, `## The whole plan\n\n${plan}`, ...last],
        }),
    choices: [
      { value: "approve", description: disputed ? "The architect is right: build it as planned." : "Build it as planned." },
      ...(canRevise ? [{
        value: "answer", requireReason: true,
        description: `${disputed ? "Side with the reviewers" : "Request a revision"}. Say what the architect should change.`,
      }] : []),
      end,
    ],
  };
};
// The findings without weight for the work, for the tasks the plan gives and for the owner; "" when there are none.
export const remarksOf = ({ findings }) => {
  const left = weighing(findings, "desirable");
  return left.length > 0 ? `Left by the plan's reviewers, and no criterion: take or leave each where your part is concerned.\n\n${bullets(left)}` : "";
};

// Reviewers run together. One valid result, even an empty findings list, is enough.
// When all fail, recover the first configured reviewer without repeating the whole round.
const reviewOf = ({ name, tell, reviewers, reviewed, found: before, session, reads, brief, leads, revise }) =>
  Effect.gen(function* () {
    const start = (step, i, more = "", correction) =>
      attempt(tell.runId, step, {
        ...(correction ? { thread: correction } : { ...session, ...reviewers[i], title: `${session.title}.${i + 1}` }),
        timeout: REVIEW_TIMEOUT,
        quiet: QUIET,
        returns: PlanReview,
        reads,
        brief: correction ? more : brief + more, leads,
      });
    const key = (i) => `${name}-review-${i + 1}`;
    const reviews = yield* Effect.all(reviewers.map((_, i) => start(key(i), i)), { concurrency: FAN_OUT });
    const recover = !reviews.some((r) => r.outcome === "done");
    for (let i = recover ? 1 : 0; i < reviews.length; i++) yield* checkTurn(key(i), reviews[i]);
    if (recover) {
      const result = yield* persist(
        key(0),
        (step, more, correction) => start(step, 0, more, correction),
        { ...tell, who: `reviewer 1 of the plan in round ${reviewed} (no reviewer returned a result)` },
        reviews[0],
      );
      if (!result) return { stop: `no result for review ${reviewed} of the plan. The owner stopped the run or withdrew the question.` };
      reviews[0] = result;
    }
    const failed = reviews.flatMap((r, i) => r.outcome === "done" ? [] : [`reviewer ${i + 1}: ${publicFailure(tell.runId, key(i), r)}`]);
    const found = {
      findings: reviews.flatMap((r) => r.outcome === "done" ? r.value.findings : []),
      missing: failed.length
        ? [...before.missing, `⚠️ Plan review ${reviewed} had missing results.\n\n${bullets(failed)}`]
        : before.missing,
    };
    if (weighing(found.findings, "blocking").length === 0) return { found, back: null };
    const text = findingsText(found.findings);
    return {
      found,
      back: {
        earlier: `Review ${reviewed}:\n\n${text}`,
        said:
          `(the plan's reviewers, not the owner) Review ${reviewed} of ${PLAN_REVIEWS} of your plan found:\n\n${text}\n\n` +
          `Revise ${revise} for blocking findings that hold. Desirable findings are optional. ` +
          "Before submitting a work plan, answer this review in `replies`. Give [] if you accept all blocking findings " +
          "or one entry per refusal. A clarification can omit the field. An omitted field keeps your answer to this review. " +
          "The owner may decide from this alone. Explain in plain words what is disputed (`dispute`), " +
          "what goes wrong for whom if the reviewer is right (`risk`), why you decline (`reason`) " +
          "and what accepting it would change and cost (`cost`).",
      },
    };
  });

// The architect's thread: `opening` starts its first session, with `first` at the end of that brief, and each later
// one goes on in it. `next`: the sessions that can start on its commit. `checkout`: its worktree, checked before each
// session. A session gives its result, or null when it gave none and the owner ended the run. `turn.left()`: the worktree as
// the last one left it. `turn.lead(lead)`: a part that a later brief of it has (`leads`
// of `attempt`), in the place of an earlier one with the same name. `turn.told()`: what the sessions with a result got in the place of such parts. `turn.found(left, beside)`: something else of the run has changed it since, or another one beside it.
export const architectOf = (tell, who, { next, checkout, ...opening }, first = "") => {
  let thread = null;
  const leads = new Map(), told = [];
  let { at } = checkout;
  const turn = (tag, returns, brief) => Effect.gen(function* () {
    let sent = [];
    const session = yield* persist(
      tag,
      (name, more, correction, since) => Effect.tap(attempt(tell.runId, name, {
        next, checkout: { ...checkout, at, since },
        ...(correction || thread ? { thread: correction ?? thread } : opening),
        timeout: SESSION_TIMEOUT,
        quiet: QUIET,
        returns,
        brief: correction ? more : brief + (thread ? "" : first) + more, leads: [...leads.values()],
      }), (result) => Effect.sync(() => { if (!correction) sent = Object.values(result.told ?? {}); })),
      { ...tell, who },
    );
    if (!session) return null;
    told.push(...sent);
    thread = session.thread;
    at = session.left;
    return session.value;
  });
  return Object.assign(turn, { left: () => at, lead: (lead) => { if (lead) leads.set(lead.what, lead); }, told: () => told, found: (left, beside) => { at = { ...(left ?? at), beside: { ...at.beside, ...beside } }; } });
};

// A plan through its turns. Each has a session of the architect (`draft`: its result by the turn, what stands of the
// last review and the words it gets) and the workflow's own check of the draft (`check`). Then come a round of review
// for a draft that asks nothing (`review`: what `reviewOf` takes of the caller) and the question to the owner (`ask`).
// `check` and `ask` answer `{ stop }` to end planning, or nothing to go on. `check` answers `{ said }` to give the
// architect another turn with those words, one more than the budget with `extra`, and `{ plan }` for what stands as
// it is. `ask` answers `{ answer }`, the owner's and maybe none, for another turn.
// The result: `{ stop }`, `{ plan }`, the draft to build with what its reviews left, `{ draft, found }`, or the turns
// used up, `{ limit, said }`.
export const planning = ({ turns, reviewers, tell, draft: session, check, review, ask }) =>
  Effect.gen(function* () {
    // Each review can send the plan back, which costs a session of the architect.
    let limit = turns + (reviewers.length > 0 ? PLAN_REVIEWS : 0);
    let said;
    let found = UNREVIEWED;
    let reviewed = 0; // the rounds of review the plan had
    let earlier = "(none: this is the first review)"; // what the reviews before found, and the architect's replies
    for (let n = 1; n <= limit; n++) {
      yield* tell.endIfClosed(`open-plan-${n}`);
      const draft = yield* session(n, found, said);
      if (!draft) return { stop: "the owner ended the run or withdrew the question when the architect gave no result" };
      found = answered(found, draft);
      const open = draft.question?.trim();
      const checked = yield* check({ n, last: n === limit, draft, open, found });
      if (checked.stop || checked.plan) return checked;
      if (checked.said) {
        ({ said } = checked);
        if (checked.extra) limit++;
        continue;
      }
      // A plan with an open question waits for the owner's answer before it is reviewed.
      if (!open && reviewed < PLAN_REVIEWS && reviewers.length > 0) {
        reviewed++;
        yield* tell.endIfClosed(`open-plan-${n}-review`);
        if (found.replies?.length) earlier += `\n\nWhat the architect did not take:\n\n${repliesText(found.replies)}`;
        const round = yield* reviewOf({ tell, reviewers, reviewed, found, ...review({ n, draft, reviewed, earlier }) });
        if (round.stop) return round;
        ({ found } = round);
        if (round.back) {
          ({ earlier, said } = round.back);
          continue;
        }
      }
      const asked = yield* ask({ n, limit, draft, open, found });
      if (asked.stop) return asked;
      if (asked.answer === undefined) return { draft, found };
      // The owner has spoken on what stood: the next plan is not held to it again.
      if (!open) found = resolved(found);
      said = Option.isSome(asked.answer)
        ? `The owner answered: ${asked.answer.value.reason}`
        : "The owner left it unanswered: decide it yourself and say what you chose, unless a rule reserves the choice for the owner. Such a choice stays undone and open.";
    }
    return { limit, said };
  });
