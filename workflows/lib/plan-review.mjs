// An epic's plan and a milestone built directly by a loop share the same review rounds.
import { FAN_OUT } from "./parallel.mjs";
import { attempt } from "./brief.mjs";
import { QUIET, REVIEW_TIMEOUT } from "./sessions.mjs";
import { publicFailure, checkTurn, persist } from "./persist.mjs";
import { Findings, validFindings, findingsText, repliesText, weighing } from "./findings.mjs";
import { bullets } from "./shell.mjs";

const S = Schema;

export const PLAN_REVIEWS = 2; // rounds of review a draft gets at most, each with a blocking finding followed by a session of the architect
const PlanReview = S.Struct({ findings: Findings }).check(S.makeFilter(validFindings));

export const UNREVIEWED = { findings: [], missing: [] };

// Every draft can answer the last review, including a clarification or an invalid draft.
// A fresh review replaces this state. Only an explicit [] withdraws a refusal between drafts.
export const answered = (found, draft) => draft.replies === undefined ? found : { ...found, replies: draft.replies };
export const resolved = ({ findings, missing }) => ({ findings: findings.filter((f) => f.weight !== "blocking"), missing });

// Never collect a reply that needs another draft when the architect cannot take another turn.
export const planQuestion = ({ turn, limit, open, subject, folded, found, approve, about, plan, stop }) => {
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
      folded,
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
export const reviewOf = ({ name, tell, reviewers, reviewed, found: before, session, brief, revise }) =>
  Effect.gen(function* () {
    const start = (step, i, more = "", correction) =>
      attempt(tell.runId, step, {
        ...(correction ? { thread: correction } : { ...session, model: reviewers[i], title: `${session.title}.${i + 1}` }),
        timeout: REVIEW_TIMEOUT,
        quiet: QUIET,
        returns: PlanReview,
        brief: correction ? more : brief + more,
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
