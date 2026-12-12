// A round of review of an architect's draft, before anything is built: of an epic's plan (lib/epic-plan.mjs), and of
// a milestone's task where a review loop builds it with no epic between (lib/program-architect.mjs). Every reviewer
// reads the draft at once, on two harnesses, and the architect's thread, which revises it, is kept warm meanwhile.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REVIEW_TIMEOUT, SESSION_TIMEOUT } from "./sessions.mjs";
import { findingFields, findingsText, repliesText, weighing } from "./findings.mjs";
import { bullets } from "./shell.mjs";
import { step } from "./step.mjs";

const { agent } = T3;
const S = Schema;

// Each draft is read by every one of them, in parallel, on two harnesses.
export const PLAN_REVIEWERS = [
  { instanceId: "claude-coder", model: "claude-fable-5-2", options: [{ id: "effort", value: "high" }] },
  { instanceId: "codex-coder", model: "gpt-6.3-astra", options: [{ id: "reasoningEffort", value: "high" }] },
];
export const PLAN_REVIEWS = 2; // rounds of review a draft gets at most, each with a blocking finding followed by a session of the architect
const PlanReview = S.Struct({ findings: S.Array(S.Struct(findingFields)) });
const WARM_AFTER = "270 seconds"; // the keeper's start, after the architect's turn: see the keeper below

// What the reviews of a plan found so far: the findings of the last one that gave a result, and the reviewers that gave none.
export const UNREVIEWED = { findings: [], missing: [] };
// `before` with the results `reviews` of the review `reviewed`. A review in which no reviewer gave a result is no review.
const foundBy = (reviews, reviewed, before) => {
  const given = reviews.filter((r) => r.outcome === "done");
  const failed = reviews.flatMap((r, i) => (r.outcome === "done" ? [] : [`reviewer ${i + 1}: ${r.reason}`])).join("; ");
  const how = given.length === 0 ? "did not take place: no reviewer gave a result" : "went without a reviewer, which gave no result";
  return {
    findings: given.length === 0 ? before.findings : given.flatMap((r) => r.value.findings),
    missing: failed ? [...before.missing, `⚠️ Review ${reviewed} of the plan ${how} (${failed}).`] : before.missing,
  };
};
// The question to the owner about a plan whose reviews are spent, for `questions` of lib/github.mjs; null when there is
// none. It is asked when the architect refuses a blocking finding in `replies`, or else to `approve` each plan; a plan
// whose architect took every finding, one found before too, is not reviewed again, and leaves nothing to decide.
// `about`: what the plan is, in short; `plan`: the whole of it; `stop`: what ending the run leaves.
export const planQuestion = ({ found, replies, approve, about, plan, stop }) => {
  const blocking = weighing(found.findings, "blocking");
  const disputed = blocking.length > 0 && replies?.length > 0;
  if (!disputed && !approve) return null;
  return {
    kind: "plan",
    ...(disputed
      ? {
          title: "The architect and the plan's reviewers disagree",
          decide: "Who is right in what is disputed below: the architect, or the reviewers?",
          why:
            "the reviewers hold that the work would be wrong, unsafe or impossible as it is planned. The architect refuses " +
            "to change that, and the plan gets no further review. Nothing is built until you answer.",
          facts: [about, `## What is disputed, as the architect puts it\n\n${repliesText(replies)}`],
          folded: { "The blocking findings in the reviewers' words, those the architect took among them": bullets(blocking), "The whole plan": plan },
        }
      : {
          title: "A plan to approve",
          decide: "Is this what is to be built?",
          why: "the run was started to have each plan approved (`approvePlan`). Nothing is built until you answer.",
          facts: [about, `## The whole plan\n\n${plan}`],
        }),
    choices: [
      { value: "approve", description: disputed ? "The architect is right: build it as planned." : "Build it as planned." },
      { value: "answer", description: `${disputed ? "The reviewers are right" : "Change it"}: say in the reason what to change; it is planned again.`, requireReason: true },
      { value: "stop", description: stop },
    ],
  };
};
// The findings without weight for the work, for the tasks the plan gives and for the owner; "" when there are none.
export const remarksOf = ({ findings }) => {
  const left = weighing(findings, "desirable");
  return left.length > 0 ? `Left by the plan's reviewers, and no criterion: take or leave each where your part is concerned.\n\n${bullets(left)}` : "";
};

// Review `reviewed` of the draft the architect's thread `planner` gave: `reviewers` each get `brief`, as sessions of
// `session` (`project`, `workspace`, `title`, `quiet`). `name` is the prefix of the round's steps, `folder` a folder
// of the run under the system's temporary one. What goes back to the architect when this review holds a blocking
// finding, `back`, `{ earlier, said }`: the findings for the next review, and for the architect's next session; else null. `found` (`foundBy`) goes in as the reviews before left it and comes back
// with this one.
export const reviewOf = ({ name, run, planner, folder, reviewers, reviewed, found: before, session, brief }) =>
  Effect.gen(function* () {
    // Claude/Fable uses the cheaper five-minute cache. Long calls, reviews and synchronous waits
    // for subagents repeatedly expired large contexts. Keep cache-warm inside sessions and this
    // keeper between turns. A thread waiting longer than its cache lifetime writes its whole
    // context again on its next turn. The keeper, a turn of that thread whose command ends at a marker, makes a
    // request every round and so keeps the cache; it starts only once the wait has lasted `WARM_AFTER`, and not
    // at all when the work ends before. The delay is a `T3.wait` that the end of the work signals: its deadline is
    // kept in the run's journal, where an `Effect.sleep` starts again on every wake of the run, and the timer of a
    // `T3.sleep` beside a running agent step can be lost and set again later. `WARM_AFTER` leaves the
    // keeper's first request within the cache's lifetime, counted from the thread's last request: its final
    // reply after the result (about 10 s), the server's check of deadlines (every 15 s) and the keeper's start.
    // shortcut: the keeper's turn stays in the architect's context, since a step cannot continue a thread from an
    // earlier turn; once T3 can fork a thread there from a workflow, send the next session to the thread as it
    // was before the keeper.
    const marker = join(folder, `${name}-reviewed`);
    const hold = `${name}-hold`;
    const keeper = agent.try(`${name}-keeper`, {
      thread: planner,
      timeout: SESSION_TIMEOUT,
      brief:
        "(the workflow, not the owner) The reviews of your plan still run. Keep this turn open until they end, so " +
        "your prompt cache lives: run this one command in the foreground with a timeout of 270000 ms, and run it " +
        "again each time it prints `still`, until it prints `done`. Then reply with the one word: waiting.\n\n" +
        `node -e "const f=require('fs'),t=Date.now(),i=setInterval(()=>{if(f.existsSync('${marker}')){console.log('done');process.exit(0)}if(Date.now()-t>230000){console.log('still');process.exit(0)}},1000)"`,
    });
    const reviewing = Effect.all(
      reviewers.map((model, i) =>
        agent.try(`${name}-review-${i + 1}`, { ...session, model, title: `${session.title}.${i + 1}`, timeout: REVIEW_TIMEOUT, returns: PlanReview, brief }),
      ),
      { concurrency: "unbounded" },
    );
    // The marker ends a running keeper, the signal one not yet started; `Signals` exists only inside a step.
    const ended = step(
      `${name}-ended`,
      { returns: S.String },
      Effect.andThen(
        Effect.sync(() => (mkdirSync(folder, { recursive: true }), writeFileSync(marker, ""))),
        T3.signal({ runId: run.id, wait: hold }, null),
      ),
    );
    const warm = Effect.flatMap(T3.wait(hold, { returns: S.Null, timeout: WARM_AFTER }), (o) => (Option.isSome(o) ? Effect.void : keeper));
    const [reviews] = yield* Effect.all([Effect.tap(reviewing, () => ended), warm], { concurrency: "unbounded" });
    const found = foundBy(reviews, reviewed, before);
    const given = reviews.some((r) => r.outcome === "done");
    if (!given || weighing(found.findings, "blocking").length === 0) return { found, back: null };
    const text = findingsText(found.findings);
    return {
      found,
      back: {
        earlier: `Review ${reviewed}:\n\n${text}`,
        said:
          `(the plan's reviewers, not the owner) Review ${reviewed} of ${PLAN_REVIEWS} of your plan found:\n\n${text}\n\n` +
          "Of the blocking ones take what holds; each you do not take goes into `replies`, for the owner to decide, and " +
          "nothing else does. The desirable ones are yours to take or leave without a word.",
      },
    };
  });
