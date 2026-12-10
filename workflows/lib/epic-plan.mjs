// The plan of an epic: the architect's sessions, each draft checked against epic.json and the rules of the system,
// reviewed, and put to the owner when it asks or is to be approved.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { persist } from "./persist.mjs";
import { PLAN_REVIEWERS, PLAN_REVIEWS, reviewOf } from "./plan-review.mjs";
import { fill } from "./shell.mjs";
import { LOOP_ROUNDS, PLANS, Plan, QUIET, SESSION_TIMEOUT } from "./epic-schema.mjs";
import { TOPICS, Topics, topicLines, topicsOf } from "./epic-rules.mjs";
import { listed, seamLines } from "./epic-text.mjs";

const { step, agent } = T3;
const S = Schema;

// The plan approved, `{ plan, outline }`, or why the run ends without one, `{ stop }`.
export const planOf = (ctx) =>
  Effect.gen(function* () {
    const { input, run, id, branch, task, headline, issue, architect, prompts, places, inRoot, names, about, scouted, owner, log } = ctx;
    let plan = null;
    let outline = "";
    // The plan: one thread of the architect, which goes on for each answer of the owner.
    const known = yield* step.try("rules-plan", { returns: Topics }, topicsOf(places.root.path));
    if (known.outcome === "failed") return { stop: known.reason };
    const topics = topicLines(known.value) || "(none: the root keeps no topics of rules)";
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
      const drafted = yield* step.try(`rules-plan-${n}`, { returns: Topics }, topicsOf(places.root.path));
      if (drafted.outcome === "failed") return { stop: drafted.reason };
      const unlisted = [...new Set(draft.repos.flatMap((r) => r.rules))].filter((name) => !drafted.value.some((t) => t.name === name));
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
        const back = yield* reviewOf({
          name: `plan-${n}`,
          run,
          planner,
          folder: join(tmpdir(), `epic-${id}`),
          reviewers,
          reviewed,
          session: { project: input.root, workspace: inRoot, title: `${headline} · plan review ${reviewed}`, quiet: QUIET },
          timeout: SESSION_TIMEOUT,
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
        });
        if (back) {
          ({ earlier, said } = back);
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
