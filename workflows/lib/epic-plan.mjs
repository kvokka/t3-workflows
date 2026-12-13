// The plan of an epic: the architect's sessions, each draft checked against epic.json and the rules of the system,
// reviewed, and put to the owner when it asks or is to be approved.
import { PLAN_REVIEWERS, QUIET, SESSION_TIMEOUT } from "./sessions.mjs";
import { planningHints } from "./lessons.mjs";
import { persist } from "./persist.mjs";
import { repliesText } from "./findings.mjs";
import { PLAN_REVIEWS, UNREVIEWED, planQuestion, remarksOf, reviewOf } from "./plan-review.mjs";
import { loopLimits, bullets, fill } from "./shell.mjs";
import { PLANS, Plan } from "./epic-schema.mjs";
import { Topics, topicLines, topicsOf } from "./epic-rules.mjs";
import { checkProjects } from "./project.mjs";
import { scoutsOf } from "./epic-scout.mjs";
import { planErrors } from "./epic-plan-check.mjs";
import { seamLines } from "./epic-text.mjs";
import { READ_RETRY, step } from "./step.mjs";

const { agent } = T3;

// The plan approved, `{ plan, outline }`, or why the run ends without one, `{ stop }`.
export const planOf = (ctx) =>
  Effect.gen(function* () {
    const { input, run, branch, task, headline, issue, architect, prompts, places, inRepo, names, about, owner, log } = ctx;
    const inRoot = inRepo("root");
    const tell = {
      runId: run.id,
      cwd: input.root,
      issue,
      thread: input.watcher ?? input.thread,
      where: `The epic plans in the root's worktree ${places.root.path}, on the branch ${branch}.`,
    };
    let planner = null;
    const turn = (tag, returns, brief) => Effect.gen(function* () {
      const session = yield* persist(
        tag,
        (name, more, correction) => agent.try(name, {
          ...(correction || planner ? { thread: correction ?? planner } : { project: input.root, workspace: inRoot, model: architect, title: `${headline} · architect` }),
          timeout: SESSION_TIMEOUT,
          quiet: QUIET,
          returns,
          brief: correction ? more : brief + more,
        }),
        { ...tell, who: "the architect" },
      );
      if (!session) return null;
      planner = session.thread;
      return session.value;
    });
    // Check the worktrees selected by base before even the selection turn or the first scout.
    const paths = names.map((name) => places[name]?.path ?? ctx.repos[name].path);
    const known = yield* step.try("rules-plan", { returns: Topics, retry: READ_RETRY },
      Effect.tryPromise({ try: () => checkProjects(places.root.path, paths), catch: (cause) => cause }));
    if (known.outcome === "failed") return { stop: known.reason };
    const scouts = yield* scoutsOf(ctx, turn);
    if (scouts.stop) return scouts;
    const hints = yield* planningHints({
      branch, task, root: places.root.path,
      projects: scouts.selected.map((repo) => ({ repo, project: ctx.repos[repo].path, worktree: places[repo]?.path })),
    });
    let plan = null;
    let outline = "";
    const topics = topicLines(known.value) || "(none: the root keeps no topics of rules)";
    let said = "(nothing yet)";
    const reviewers = input.planReviewers ?? PLAN_REVIEWERS;
    const { ciCycles, reviews: loopReviews } = loopLimits(input);
    let reviewed = 0; // the rounds of review the plan had
    let earlier = "(none: this is the first review)"; // what the reviews before found, and the architect's replies
    let found = UNREVIEWED;
    let disputed = [];
    const answers = [];
    let expansions = 0;
    for (let n = 1; n <= PLANS + PLAN_REVIEWS + expansions && plan === null; n++) {
      const brief = n > 1
        ? `${said}\n\nGive the plan again, whole, as your result.`
        : fill(prompts.architect, {
            task, hints, repos: about(names), digests: scouts.digests(), root: places.root.path, branch, ciCycles, loopReviews, topics,
            timeout: SESSION_TIMEOUT, quiet: QUIET,
          });
      const draft = yield* turn(`plan-${n}`, Plan, brief);
      if (!draft) return { stop: "the owner ended the run or withdrew the question when the architect gave no result" };
      // A draft can ask who owns the work before it has a single task to route.
      const open = draft.question?.trim();
      if (!open) {
        // The architect may add a topic in its commit: the names are checked against the root as it left it.
        const drafted = yield* step.try(`rules-plan-${n}`, { returns: Topics, retry: READ_RETRY }, topicsOf(places.root.path));
        if (drafted.outcome === "failed") return { stop: drafted.reason };
        const errors = planErrors(draft, names, drafted.value.map((t) => t.name));
        if (errors.length) {
          said = `(the workflow, not the owner) the plan cannot be run: ${errors.join("; ")}`;
          continue;
        }
        // A valid plan has a single task for each repository, including both sides of every seam.
        const added = yield* scouts.scout(draft.repos.map((r) => r.repo));
        if (added) {
          expansions++;
          said = `The plan involves more repositories. Their scouts found:\n\n${added}`;
          continue;
        }
      }
      const text =
        `## ${draft.title}\n\nCriteria:\n${bullets(draft.criteria)}\n\n` +
        draft.repos
          .map((r) => `### \`${r.repo}\`\n${r.task}\n\nDone when: ${r.done}${r.rules.length > 0 ? `\n\nRules: ${r.rules.join(", ")}` : ""}`)
          .join("\n\n") +
        `\n\nSeams:\n${seamLines(draft.seams)}` +
        (draft.root ? `\n\nChanged in the root: ${draft.root}` : "") +
        (draft.rest?.trim() ? `\n\nNot built by this epic, for a later one: ${draft.rest.trim()}` : "") +
        (draft.decisions?.length ? `\n\nFor the owner, left out of the plan:\n${bullets(draft.decisions)}` : "");
      // A clarification may come with a refusal. Keep it until a fresh review or an explicit
      // response to the findings (an empty list means the architect took them all).
      if (draft.replies) disputed = draft.replies;
      // A plan with an open question waits for the owner's answer before it is reviewed.
      if (!open && reviewed < PLAN_REVIEWS && reviewers.length > 0) {
        reviewed++;
        if (disputed.length) earlier += `\n\nWhat the architect did not take:\n\n${repliesText(disputed)}`;
        const review = yield* reviewOf({
          name: `plan-${n}`,
          tell,
          reviewers,
          reviewed,
          found,
          session: { project: input.root, workspace: inRoot, title: `${headline} · plan review ${reviewed}` },
          brief: fill(prompts["plan-review"], {
            task,
            repos: about(names),
            answers: answers.join("\n") || "(none)",
            digests: scouts.digests(),
            plan: text,
            waits: draft.seams.flatMap((s, i) => s.afterPrevious ? [i + 1] : []).join(", ") || "(none)",
            root: places.root.path,
            branch,
            ciCycles,
            loopReviews,
            topics,
            timeout: SESSION_TIMEOUT,
            review: reviewed,
            reviews: PLAN_REVIEWS,
            earlier,
            quiet: QUIET,
          }),
        });
        if (review.stop) return review;
        found = review.found;
        disputed = [];
        if (review.back) {
          ({ earlier, said } = review.back);
          continue;
        }
      }
      const remarks = remarksOf(found);
      const shown = [text, remarks, ...found.missing].filter(Boolean).join("\n\n");
      const stopping = "End the run. The root's branch keeps what the architect committed.";
      const question = open
        ? {
            title: "Question of the architect",
            kind: "question",
            decide: "The architect of the epic needs your decision",
            why: "no repository can settle it, and the plan depends on it. Nothing is built until you answer.",
            facts: [open],
            folded: { "The plan so far": shown },
            choices: [
              { value: "answer", description: "Your answer is the reason; the architect plans again with it.", requireReason: true },
              { value: "stop", description: stopping },
            ],
          }
        : planQuestion({
            found,
            replies: disputed,
            approve: input.approvePlan,
            about: [`## ${draft.title}`, bullets(draft.repos.map((r) => `\`${r.repo}\`: ${r.done}`)), ...found.missing].join("\n\n"),
            plan: shown,
            stop: stopping,
          });
      if (question) {
        const answer = yield* owner(question);
        // A question withdrawn unanswered: an open question is the architect's to decide, a plan stands approved.
        const choice = Option.getOrNull(answer)?.choice;
        if (choice === "stop") return { stop: "the owner ended the run at the plan" };
        if (open || choice === "answer") {
          if (Option.isSome(answer)) answers.push(`- Asked about ${open || shown}\n  The owner answered: ${answer.value.reason}`);
          if (!open) {
            found = { ...found, findings: found.findings.filter((f) => f.weight !== "blocking") };
            disputed = [];
          }
          said = Option.isSome(answer)
            ? `The owner answered: ${answer.value.reason}`
            : "The owner left it unanswered: decide it yourself and say what you chose.";
          continue;
        }
      }
      plan = remarks ? { ...draft, repos: draft.repos.map((r) => ({ ...r, task: `${r.task}\n\n${remarks}` })) } : draft;
      outline = shown;
      log.push(`# The plan\n\n${shown}`);
    }
    if (plan === null) return { stop: `no plan after ${PLANS + PLAN_REVIEWS + expansions} planning sessions of the architect: ${said}` };
    return { plan, outline };
  });
