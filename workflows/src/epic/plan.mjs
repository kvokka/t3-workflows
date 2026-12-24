// The plan of an epic: the architect's sessions, each draft checked against epic.json and the rules of the system,
// reviewed, and put to the owner when it asks or is to be approved.
import { commitsOf, privateHandoff } from "../sessions/brief.mjs";
import { ARCHITECT, PLAN_REVIEWERS, QUIET, SESSION_TIMEOUT } from "../settings/roles.mjs";
import { planningHints } from "../hints/hints.mjs";
import { PLAN_REVIEWS, architectOf, planQuestion, planning, remarksOf } from "../planning/review.mjs";
import { loopLimits } from "../runs/results.mjs";
import { bullets, fill } from "../sessions/prompts.mjs";
import { runLink } from "../engine/shell.mjs";
import { PLANS, planAnswersOf, planResult } from "./schema.mjs";
import { Snapshot, snapshotOf, Topics, topicLines, topicsOf } from "./rules.mjs";
import { scoutsOf } from "./scout.mjs";
import { planErrors } from "./plan-check.mjs";
import { epicChanges } from "../planning/changes.mjs";
import { neighboursOf, seamLines, taskFor } from "./text.mjs";
import { closureError } from "../program/told.mjs";
import { EPIC } from "../program/keys.mjs";
import { READ_RETRY, step } from "../engine/step.mjs";

// The plan approved, `{ plan, outline }`, or why the run ends without one, `{ stop }`.
export const planOf = (ctx) =>
  Effect.gen(function* () {
    const { input, run, branch, headline, issue, prompts, places, inRepo, names, about, owner, log } = ctx;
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
    const turn = architectOf(tell, "the architect",
      { project: input.root, workspace: inRoot, model: input.architect ?? ARCHITECT, title: `${headline} · architect` },
      prior ? `\n\n${privateHandoff(prior)}` : "");
    const known = yield* step.try("rules-plan", { returns: Topics, retry: READ_RETRY }, topicsOf(places.root.path));
    if (known.outcome === "failed") return { stop: known.reason };
    const scouts = yield* scoutsOf(ctx, turn);
    if (scouts.stop) return scouts;
    const hints = yield* planningHints({
      branch, task, root: places.root.path,
      projects: scouts.selected.map((repo) => ({ repo, project: ctx.repos[repo].path, worktree: places[repo].path })),
    });
    let snapshot;
    const topics = (list) => topicLines(list) || "(none: the root keeps no topics of rules)";
    const { ciCycles, reviews: loopReviews } = loopLimits(input);
    const answers = [];
    const textOf = (draft) =>
      `## ${draft.title}\n\nCriteria:\n${bullets(draft.criteria)}\n\n` +
      draft.repos
        .map((r) => `### \`${r.repo}\`\n${r.task}\n\nDone when: ${r.done}${r.rules.length > 0 ? `\n\nRules: ${r.rules.join(", ")}` : ""}`)
        .join("\n\n") +
      `\n\nSeams:\n${seamLines(draft.seams)}` +
      (draft.root ? `\n\nChanged in the root: ${draft.root}` : "") +
      (draft.rest?.trim() ? `\n\nNot built by this epic, for a later one: ${draft.rest.trim()}` : "") +
      (draft.decisions?.length ? `\n\nFor the owner, left out of the plan:\n${bullets(draft.decisions)}` : "");
    const shownOf = (draft, found) => [textOf(draft), remarksOf(found), ...found.missing].filter(Boolean).join("\n\n");
    const planned = yield* planning({
      turns: PLANS,
      reviewers: input.planReviewers ?? PLAN_REVIEWERS,
      tell,
      draft: (n, found, said) => turn(`plan-${n}`, planResult(found), n > 1
        ? `${said}\n\nGive the plan again, whole, as your result.`
        : fill(prompts.architect, {
            task, milestone, hints, repos: about(names), digests: scouts.digests(), root: places.root.path, branch, ciCycles, loopReviews, topics: topics(known.value),
            timeout: SESSION_TIMEOUT, quiet: QUIET, commits: commitsOf(EPIC, run.id, issue),
          }) + (input.begun
            ? "\n\nPlan the work that remains. Apply each owner answer to every affected task without quoting the private handoff. " +
              "Give each repository with commits or stashes to recover a task, " +
              "even if recovery is all it needs. The exception is a root with only shared documents to recover " +
              "and no other task. Merge those changes yourself."
            : "")),
      check: ({ n, draft, open }) => Effect.gen(function* () {
        // A draft can ask who owns the work before it has a single task to route.
        if (open) return {};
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
        if (errors.length) return { said: `(the workflow, not the owner) the plan cannot be run: ${errors.join("; ")}` };
        // A valid plan has a single task for each repository, including both sides of every seam.
        const added = yield* scouts.scout(draft.repos.map((r) => r.repo), snapshot.head);
        return added ? { said: `The plan involves more repositories. Their scouts found:\n\n${added}`, extra: true } : {};
      }),
      review: ({ n, draft, reviewed, earlier }) => ({
        revise: "the plan",
        name: `plan-${n}`,
        session: { project: input.root, workspace: inRoot, title: `${headline} · plan review ${reviewed}` },
        brief: fill(prompts["plan-review"], {
          task, milestone,
          repos: neighboursOf(ctx, { rootHead: snapshot.head }),
          answers: privateHandoff([prior, ...answers].filter(Boolean).join("\n")) || "(none)",
          digests: scouts.digests(),
          plan: textOf(draft),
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
      }),
      ask: ({ n, limit, draft, open, found }) => Effect.gen(function* () {
        const shown = shownOf(draft, found);
        const question = planQuestion({
          turn: n, limit, subject: "the epic", open: open && runLink(run.id, "Read the question and draft in T3"),
          found,
          approve: input.approvePlan,
          about: [`## ${draft.title}`, bullets(draft.repos.map((r) => `\`${r.repo}\`: ${r.done}`)), ...found.missing].join("\n\n"),
          plan: shown,
          stop: "End the run. The root's branch keeps what the architect committed.",
        });
        if (!question || question.stop) return question ?? {};
        const details = open ? `${open}\n\n## The plan so far\n\n${shown}` : input.milestonePlan;
        const answer = yield* owner(question, details);
        const choice = Option.getOrNull(answer)?.choice;
        if (choice === "stop") return { stop: "the owner ended the run at the plan" };
        if (choice === "answer") {
          const asked = open || [question.decide, ...question.facts, details, ...Object.values(question.folded ?? {})].filter(Boolean).join("\n\n");
          answers.push(`- Asked about ${asked}\n  The owner answered: ${answer.value.reason}`);
          // Save just this run's exchanges before another turn can stop planning.
          yield* step(`keep-answer-${n}`, { returns: Schema.Void }, planAnswersOf(run.id).set(answers.join("\n")));
        }
        // A question withdrawn unanswered: an open question is the architect's to decide, a plan stands approved.
        return open || choice === "answer" ? { answer } : {};
      }),
    });
    if (planned.stop) return planned;
    if (!planned.draft) return { stop: `no plan after ${planned.limit} planning sessions of the architect: ${planned.said}` };
    const { draft, found } = planned;
    const remarks = remarksOf(found);
    const outline = shownOf(draft, found);
    log.push(`# The plan\n\n${outline}`);
    return { plan: remarks ? { ...draft, repos: draft.repos.map((r) => ({ ...r, task: `${r.task}\n\n${remarks}` })) } : draft, outline, snapshot };
  });
