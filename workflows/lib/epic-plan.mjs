// The plan of an epic: the architect's sessions, each draft checked against epic.json and the rules of the system,
// reviewed, and put to the owner when it asks or is to be approved.
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { persist } from "./persist.mjs";
import { fill } from "./shell.mjs";
import {
  LOOP_ROUNDS,
  PLANS,
  PLAN_REVIEWERS,
  PLAN_REVIEWS,
  Plan,
  PlanReview,
  QUIET,
  REVIEW_TIMEOUT,
  SESSION_TIMEOUT,
} from "./epic-schema.mjs";
import { SystemRules, TOPICS, rulesOf, topicLines } from "./epic-rules.mjs";
import { listed, seamLines } from "./epic-text.mjs";

const { step, agent } = T3;
const S = Schema;
const WARM_AFTER = "270 seconds"; // the keeper's start, after the architect's turn: see the keeper below

// The plan approved, `{ plan, outline }`, or why the run ends without one, `{ stop }`.
export const planOf = (ctx) =>
  Effect.gen(function* () {
    const { input, run, id, branch, task, headline, issue, architect, prompts, places, inRoot, names, about, scouted, owner, log } = ctx;
    let plan = null;
    let outline = "";
    // The plan: one thread of the architect, which goes on for each answer of the owner.
    const known = yield* step("rules-plan", { returns: SystemRules }, rulesOf(places.root.path));
    const topics = topicLines(known.topics) || "(none: the root keeps no topics of rules)";
    let said = "(nothing yet)";
    let planner = null;
    const reviewers = input.planReviewers ?? PLAN_REVIEWERS;
    const rounds = input.rounds ?? LOOP_ROUNDS;
    let reviewed = 0; // the rounds of review the plan had
    let earlier = "(none: this is the first review)"; // what the reviews before found, and the architect's replies
    for (let n = 1; n <= PLANS + PLAN_REVIEWS && plan === null; n++) {
      const planned = yield* persist(
        `plan-${n}`,
        (name, more) =>
          agent.try(name, {
            ...(planner ? { thread: planner } : { project: input.root, workspace: inRoot, model: architect, title: `${headline} · architect` }),
            timeout: SESSION_TIMEOUT,
            quiet: QUIET,
            returns: Plan,
            brief:
              (planner
                ? `${said}\n\nGive the plan again, whole, as your result.`
                : fill(prompts.architect, {
                    task,
                    repos: about(names),
                    digests: scouted,
                    root: places.root.path,
                    branch,
                    rounds,
                    topics,
                    timeout: SESSION_TIMEOUT,
                    quiet: QUIET,
                  })) + more,
          }),
        {
          runId: run.id,
          who: "the architect",
          cwd: input.root,
          issue,
          thread: input.watcher ?? input.thread,
          where: `The epic plans in the root's worktree ${places.root.path}, on the branch ${branch}.`,
        },
      );
      if (planned === null) return { stop: "the owner ended the run when the architect died" };
      planner = planned.thread;
      const draft = planned.value;
      const unknown = [...draft.repos.map((r) => r.repo), ...draft.seams.flatMap((s) => [s.provider, ...s.consumers])].filter(
        (name) => !names.includes(name),
      );
      // The architect may add a topic in its commit: the names are checked against the root as it left it.
      const drafted = yield* step(`rules-plan-${n}`, { returns: SystemRules }, rulesOf(places.root.path));
      const unlisted = [...new Set(draft.repos.flatMap((r) => r.rules))].filter((name) => !drafted.topics.some((t) => t.name === name));
      const outside = draft.seams.flatMap((s) => [s.provider, ...s.consumers]).filter((name) => !draft.repos.some((r) => r.repo === name));
      if (unknown.length > 0 || outside.length > 0 || unlisted.length > 0 || draft.repos.length === 0) {
        said =
          `(the workflow, not the owner) the plan cannot be run: ` +
          [
            unknown.length > 0 && `epic.json names no repository ${[...new Set(unknown)].join(", ")}`,
            outside.length > 0 && `a seam names ${[...new Set(outside)].join(", ")}, which has no task in the plan`,
            unlisted.length > 0 && `the root has no topic of rules ${unlisted.join(", ")} in ${TOPICS}/`,
            draft.repos.length === 0 && "it gives no repository a task",
          ]
            .filter(Boolean)
            .join("; ");
        continue;
      }
      const text =
        `## ${draft.title}\n\nCriteria:\n${listed(draft.criteria)}\n\n` +
        draft.repos
          .map((r) => `### \`${r.repo}\`\n${r.task}\n\nDone when: ${r.done}${r.rules.length > 0 ? `\n\nRules: ${r.rules.join(", ")}` : ""}`)
          .join("\n\n") +
        `\n\nSeams:\n${seamLines(draft.seams)}` +
        (draft.root ? `\n\nChanged in the root: ${draft.root}` : "") +
        (draft.rest?.trim() ? `\n\nNot built by this epic, for a later one: ${draft.rest.trim()}` : "") +
        (draft.decisions?.length ? `\n\nFor the owner, left out of the plan:\n${listed(draft.decisions)}` : "");
      // A plan with an open question waits for the owner's answer before it is reviewed.
      if (!draft.question && reviewed < PLAN_REVIEWS && reviewers.length > 0) {
        reviewed++;
        if (draft.replies) earlier += `\n\nThe architect's replies:\n${draft.replies}`;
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
        const marker = join(tmpdir(), `epic-${id}`, `plan-${n}-reviewed`);
        const hold = `plan-${n}-hold`;
        const keeper = agent.try(`plan-${n}-keeper`, {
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
            agent.try(`plan-${n}-review-${i + 1}`, {
              project: input.root,
              workspace: inRoot,
              model,
              title: `${headline} · plan review ${reviewed}.${i + 1}`,
              timeout: REVIEW_TIMEOUT,
              quiet: QUIET,
              returns: PlanReview,
              brief: fill(prompts["plan-review"], {
                task,
                repos: about(names),
                digests: scouted,
                plan: text,
                root: places.root.path,
                branch,
                rounds,
                topics,
                timeout: SESSION_TIMEOUT,
                review: reviewed,
                reviews: PLAN_REVIEWS,
                earlier,
                quiet: QUIET,
              }),
            }),
          ),
          { concurrency: "unbounded" },
        );
        // The marker ends a running keeper, the signal one not yet started; `Signals` exists only inside a step.
        const ended = step(
          `plan-${n}-ended`,
          { returns: S.String },
          Effect.andThen(
            Effect.sync(() => (mkdirSync(join(tmpdir(), `epic-${id}`), { recursive: true }), writeFileSync(marker, ""))),
            T3.signal({ runId: run.id, wait: hold }, null),
          ),
        );
        const warm = Effect.flatMap(T3.wait(hold, { returns: S.Null, timeout: WARM_AFTER }), (o) =>
          Option.isSome(o) ? Effect.void : keeper,
        );
        const [reviews] = yield* Effect.all([Effect.tap(reviewing, () => ended), warm], { concurrency: "unbounded" });
        const revise = reviews.flatMap((r, i) =>
          r.outcome === "done" && r.value.verdict === "revise" ? [`### Reviewer ${i + 1}\n${r.value.findings}`] : [],
        );
        if (revise.length > 0) {
          earlier = `Review ${reviewed}:\n\n${revise.join("\n\n")}`;
          said =
            `(the plan's reviewers, not the owner) Review ${reviewed} of ${PLAN_REVIEWS} of your plan found:\n\n${revise.join("\n\n")}\n\n` +
            "Take what holds; what you do not take goes into `replies`, one line each, with the reason.";
          continue;
        }
      }
      if (draft.question || input.approvePlan) {
        const answer = yield* owner(
          draft.question ? "Question of the architect" : "The plan of an epic",
          draft.question ? `${draft.question}\n\nThe plan so far:\n\n${text}` : text,
          [
            ...(draft.question ? [] : [{ value: "approve", description: "Run the plan as it is." }]),
            { value: "answer", description: "Your answer is the reason; the architect plans again with it.", requireReason: true },
            { value: "stop", description: "End the run." },
          ],
        );
        // A question withdrawn unanswered: an open question is the architect's to decide, a plan stands approved.
        const choice = Option.isSome(answer) ? answer.value.choice : draft.question ? "answer" : "approve";
        if (choice === "stop") return { stop: "the owner ended the run at the plan" };
        if (choice === "answer") {
          said = Option.isSome(answer)
            ? `The owner answered: ${answer.value.reason}`
            : "The owner left it unanswered: decide it yourself and say what you chose.";
          continue;
        }
      }
      plan = draft;
      outline = text;
      log.push(`# The plan\n\n${text}`);
    }
    if (plan === null) return { stop: `no plan after ${PLANS + PLAN_REVIEWS} sessions of the architect: ${said}` };
    return { plan, outline };
  });
