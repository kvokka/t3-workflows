// The plan of an epic: the architect's sessions, each draft checked against epic.json and the rules of the system,
// reviewed, and put to the owner when it asks or is to be approved.
import { attempt, commitsOf, privateHandoff } from "./brief.mjs";
import { PLAN_REVIEWERS, QUIET, SESSION_TIMEOUT } from "./sessions.mjs";
import { planningHints } from "./lessons.mjs";
import { persist } from "./persist.mjs";
import { repliesText } from "./findings.mjs";
import { PLAN_REVIEWS, UNREVIEWED, answered, resolved, planQuestion, remarksOf, reviewOf } from "./plan-review.mjs";
import { loopLimits, bullets, fill, runLink } from "./shell.mjs";
import { PLANS, planAnswersOf, planResult } from "./epic-schema.mjs";
import { Snapshot, snapshotOf, Topics, topicLines, topicsOf } from "./epic-rules.mjs";
import { scoutsOf } from "./epic-scout.mjs";
import { planErrors } from "./epic-plan-check.mjs";
import { epicChanges } from "./plan-changes.mjs";
import { neighboursOf, seamLines, taskFor } from "./epic-text.mjs";
import { closureError } from "./program-told.mjs";
import { EPIC } from "./program-keys.mjs";
import { READ_RETRY, step } from "./step.mjs";

// The plan approved, `{ plan, outline }`, or why the run ends without one, `{ stop }`.
export const planOf = (ctx) =>
  Effect.gen(function* () {
    const { input, run, branch, headline, issue, architect, prompts, places, inRepo, names, about, owner, log } = ctx;
    const task = taskFor(ctx);
    const milestone = input.milestonePlan
      ? `${input.milestonePlan}\n\nCheck the plan against these program settings. Keep them out of tasks, questions and public reports.` : "";
    const prior = input.begun?.planAnswers;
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
        (name, more, correction) => attempt(run.id, name, {
          writes: true,
          ...(correction || planner ? { thread: correction ?? planner } : { project: input.root, workspace: inRoot, model: architect, title: `${headline} · architect` }),
          timeout: SESSION_TIMEOUT,
          quiet: QUIET,
          returns,
          brief: correction ? more : brief + (!planner && prior ? `\n\n${privateHandoff(prior)}` : "") + more,
        }),
        { ...tell, who: "the architect" },
      );
      if (!session) return null;
      planner = session.thread;
      return session.value;
    });
    const known = yield* step.try("rules-plan", { returns: Topics, retry: READ_RETRY }, topicsOf(places.root.path));
    if (known.outcome === "failed") return { stop: known.reason };
    const scouts = yield* scoutsOf(ctx, turn);
    if (scouts.stop) return scouts;
    const hints = yield* planningHints({
      branch, task, root: places.root.path,
      projects: scouts.selected.map((repo) => ({ repo, project: ctx.repos[repo].path, worktree: places[repo].path })),
    });
    let plan = null;
    let outline = "";
    let snapshot;
    const topics = (list) => topicLines(list) || "(none: the root keeps no topics of rules)";
    let said = "(nothing yet)";
    const reviewers = input.planReviewers ?? PLAN_REVIEWERS;
    const { ciCycles, reviews: loopReviews } = loopLimits(input);
    let reviewed = 0; // the rounds of review the plan had
    let earlier = "(none: this is the first review)"; // what the reviews before found, and the architect's replies
    let found = UNREVIEWED;
    const answers = [];
    let limit = PLANS + PLAN_REVIEWS;
    for (let n = 1; n <= limit && plan === null; n++) {
      const brief = n > 1
        ? `${said}\n\nGive the plan again, whole, as your result.`
        : fill(prompts.architect, {
            task, milestone, hints, repos: about(names), digests: scouts.digests(), root: places.root.path, branch, ciCycles, loopReviews, topics: topics(known.value),
            timeout: SESSION_TIMEOUT, quiet: QUIET, commits: commitsOf(EPIC, run.id, issue),
          }) + (input.begun
            ? "\n\nPlan the work that remains. Apply each owner answer to every affected task without quoting the private handoff. " +
              "Give each repository with commits or stashes to recover a task, " +
              "even if recovery is all it needs. The exception is a root with only shared documents to recover " +
              "and no other task. Merge those changes yourself."
            : "");
      const draft = yield* turn(`plan-${n}`, planResult(found), brief);
      if (!draft) return { stop: "the owner ended the run or withdrew the question when the architect gave no result" };
      found = answered(found, draft);
      // A draft can ask who owns the work before it has a single task to route.
      const open = draft.question?.trim();
      if (!open) {
        // The architect may add a topic in its commit: the names are checked against the root as it left it.
        const drafted = yield* step.try(`rules-plan-${n}`, { returns: Schema.Struct({ snapshot: Snapshot, refused: Schema.String }), retry: READ_RETRY },
          Effect.flatMap(snapshotOf(places.root.path, branch), (snapshot) =>
            Effect.map(epicChanges(places.root, snapshot.head, draft), (refused) => ({ snapshot, refused }))));
        if (drafted.outcome === "failed") return { stop: drafted.reason };
        ({ snapshot } = drafted.value);
        const errors = planErrors(draft, names, snapshot.rules.topics.map((t) => t.name));
        if (drafted.value.refused) errors.push(drafted.value.refused);
        const oversized = issue && input.waited && closureError(input.waited, names, draft.rest, run.id);
        if (oversized) errors.push(oversized);
        if (errors.length) {
          said = `(the workflow, not the owner) the plan cannot be run: ${errors.join("; ")}`;
          continue;
        }
        // A valid plan has a single task for each repository, including both sides of every seam.
        const added = yield* scouts.scout(draft.repos.map((r) => r.repo), snapshot.head);
        if (added) {
          limit++;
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
      // A plan with an open question waits for the owner's answer before it is reviewed.
      if (!open && reviewed < PLAN_REVIEWS && reviewers.length > 0) {
        reviewed++;
        if (found.replies?.length) earlier += `\n\nWhat the architect did not take:\n\n${repliesText(found.replies)}`;
        const review = yield* reviewOf({
          revise: "the plan",
          name: `plan-${n}`,
          tell,
          reviewers,
          reviewed,
          found,
          session: { project: input.root, workspace: inRoot, title: `${headline} · plan review ${reviewed}` },
          brief: fill(prompts["plan-review"], {
            task, milestone,
            repos: neighboursOf(ctx, { rootHead: snapshot.head }),
            answers: privateHandoff([prior, ...answers].filter(Boolean).join("\n")) || "(none)",
            digests: scouts.digests(),
            plan: text,
            waits: draft.seams.flatMap((s, i) => s.afterPrevious ? [i + 1] : []).join(", ") || "(none)",
            branch,
            ciCycles,
            loopReviews,
            topics: topics(snapshot.rules.topics),
            timeout: SESSION_TIMEOUT,
            review: reviewed,
            reviews: PLAN_REVIEWS,
            earlier,
            quiet: QUIET,
          }),
        });
        if (review.stop) return review;
        found = review.found;
        if (review.back) {
          ({ earlier, said } = review.back);
          continue;
        }
      }
      const remarks = remarksOf(found);
      const shown = [text, remarks, ...found.missing].filter(Boolean).join("\n\n");
      const stopping = "End the run. The root's branch keeps what the architect committed.";
      const question = planQuestion({
        turn: n, limit, subject: "the epic", open: open && runLink(run.id, "Read the question and draft in T3"),
        found,
        approve: input.approvePlan,
        about: [`## ${draft.title}`, bullets(draft.repos.map((r) => `\`${r.repo}\`: ${r.done}`)), ...found.missing].join("\n\n"),
        plan: shown,
        stop: stopping,
      });
      if (question?.stop) return question;
      if (question) {
        const details = open ? `${open}\n\n## The plan so far\n\n${shown}` : input.milestonePlan;
        const answer = yield* owner(question, details);
        // A question withdrawn unanswered: an open question is the architect's to decide, a plan stands approved.
        const choice = Option.getOrNull(answer)?.choice;
        if (choice === "stop") return { stop: "the owner ended the run at the plan" };
        if (open || choice === "answer") {
          if (Option.isSome(answer)) {
            const asked = open || [question.decide, ...question.facts, details, ...Object.values(question.folded ?? {})].filter(Boolean).join("\n\n");
            answers.push(`- Asked about ${asked}\n  The owner answered: ${answer.value.reason}`);
            // Save just this run's exchanges before another turn can stop planning.
            yield* step(`keep-answer-${n}`, { returns: Schema.Void }, planAnswersOf(run.id).set(answers.join("\n")));
          }
          if (!open) found = resolved(found);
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
    if (plan === null) return { stop: `no plan after ${limit} planning sessions of the architect: ${said}` };
    return { plan, outline, snapshot };
  });
