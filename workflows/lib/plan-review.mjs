// A round of review of an architect's draft, before anything is built: of an epic's plan (lib/epic-plan.mjs), and of
// a milestone's task where a review loop builds it with no epic between (lib/program-architect.mjs). Every reviewer
// reads the draft at once, on two harnesses, and the architect's thread, which revises it, is kept warm meanwhile.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { step, agent } = T3;
const S = Schema;

// Each draft is read by every one of them, in parallel, on two harnesses.
export const PLAN_REVIEWERS = [
  { instanceId: "claude-coder", model: "claude-fable-5-2", options: [{ id: "effort", value: "high" }] },
  { instanceId: "codex-coder", model: "gpt-6.2-astra", options: [{ id: "reasoningEffort", value: "high" }] },
];
export const PLAN_REVIEWS = 2; // rounds of review a draft gets at most, each but a passing one followed by a session of the architect
const PlanReview = S.Struct({ verdict: S.Literals(["pass", "revise"]), findings: S.String });
const REVIEW_TIMEOUT = "30 minutes"; // a review reads and writes nothing
const WARM_AFTER = "270 seconds"; // the keeper's start, after the architect's turn: see the keeper below

// Review `reviewed` of the draft the architect's thread `planner` gave: `reviewers` each get `brief`, as sessions of
// `session` (`project`, `workspace`, `title`, `quiet`). `name` is the prefix of the round's steps, `folder` a folder
// of the run under the system's temporary one, `timeout` that of a session of the architect. What goes back to the
// architect when a reviewer asks to revise, `{ earlier, said }`: the findings for the next review, and for the
// architect's next session; null when all pass. A reviewer that fails counts as no finding.
export const reviewOf = ({ name, run, planner, folder, reviewers, reviewed, session, timeout, brief }) =>
  Effect.gen(function* () {
    // A thread that waits on work outside it longer than its prompt cache lives (5 minutes) writes its whole
    // context again on its next turn. The keeper, a turn of that thread whose command ends at a marker, makes a
    // request every round and so keeps the cache; it starts only once the wait has lasted `WARM_AFTER`, and not
    // at all when the work ends before. The delay is a `T3.wait` that the end of the work signals: its deadline is
    // kept in the run's journal, where a sleep of the run starts again on every wake. `WARM_AFTER` leaves the
    // keeper's first request within the cache's lifetime, counted from the thread's last request: its final
    // reply after the result (about 10 s), the server's check of deadlines (every 15 s) and the keeper's start.
    // shortcut: the keeper's turn stays in the architect's context, since a step cannot continue a thread from an
    // earlier turn; once T3 can fork a thread there from a workflow, send the next session to the thread as it
    // was before the keeper.
    const marker = join(folder, `${name}-reviewed`);
    const hold = `${name}-hold`;
    const keeper = agent.try(`${name}-keeper`, {
      thread: planner,
      timeout,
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
    const revise = reviews.flatMap((r, i) => (r.outcome === "done" && r.value.verdict === "revise" ? [`### Reviewer ${i + 1}\n${r.value.findings}`] : []));
    if (revise.length === 0) return null;
    return {
      earlier: `Review ${reviewed}:\n\n${revise.join("\n\n")}`,
      said:
        `(the plan's reviewers, not the owner) Review ${reviewed} of ${PLAN_REVIEWS} of your plan found:\n\n${revise.join("\n\n")}\n\n` +
        "Take what holds; what you do not take goes into `replies`, one line each, with the reason.",
    };
  });
