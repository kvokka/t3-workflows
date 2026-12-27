// The plan of an epic: the architect's sessions, each draft checked against the map of the repositories, reviewed, and
// put to the owner when it asks or is to be approved.
import { runLink } from "../engine/links.mjs";
import { READ_RETRY, step } from "../engine/step.mjs";
import { bullets, fill } from "../engine/text.mjs";
import { closureError } from "../github/record.mjs";
import { planningHints } from "../hints/hints.mjs";
import { astray, epicChanges, unfinished } from "../planning/changes.mjs";
import { architectOf, PLAN_REVIEWS, planning, planQuestion, remarksOf } from "../planning/review.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { sessionsIn } from "../project/principles.mjs";
import { asRecorded, lookingAt } from "../runs/ownership.mjs";
import { loopLimits } from "../runs/results.mjs";
import { EPIC } from "../runs/runs.mjs";
import { commitsOf, privateHandoff } from "../sessions/brief.mjs";
import { QUIET, SESSION_TIMEOUT } from "../sessions/limits.mjs";
import { presetOf } from "../settings/roles.mjs";
import { sessionOf } from "../settings/run.mjs";
import { planErrors } from "./plan-check.mjs";
import { planAnswersOf, planResult, PLANS, treeOf } from "./schema.mjs";
import { scoutsOf } from "./scout.mjs";
import { neighboursOf, seamLines, taskFor } from "./text.mjs";

// The plan approved, `{ plan, outline, head }` with the platform's commit it stands on, or why the run ends without one,
// `{ stop }`.
export const planOf = (ctx) =>
  Effect.gen(function* () {
    const { input, run, settings, refs, branch, headline, issue, prompts, places, inRepo, names, about, owner, log } = ctx;
    const task = taskFor(ctx);
    const milestone = input.parent
      ? `${input.parent.plan}\n\nCheck the plan against these program settings. Keep them out of tasks, questions and public reports.` : "";
    const prior = input.begun?.planAnswers;
    const { path } = places[PLATFORM];
    const session = { project: input.project, refs: refs[PLATFORM] };
    const answers = [];
    const tell = {
      runId: run.id,
      cwd: input.project,
      issue,
      thread: input.thread,
      endIfClosed: ctx.endIfClosed,
      where: `The epic plans in the platform's worktree ${path}, on the branch ${branch}.`,
      heard: (name, word) => {
        answers.push(`- the owner, after a session gave no result: ${word}`);
        return step(`${name}/kept`, { returns: Schema.Void }, planAnswersOf(run.id).keep(name, answers.at(-1)));
      },
    };
    const turn = architectOf(tell, "the architect",
      { ...session, workspace: inRepo(PLATFORM), ...sessionOf(settings, "architect"), title: `${headline} · architect`,
        checkout: { ...treeOf(ctx, PLATFORM), at: { head: places[PLATFORM].base, dirty: 0 } },
        next: sessionsIn(settings, presetOf, { ...input, workflow: EPIC }) },
      prior ? `\n\n${privateHandoff(prior)}` : "");
    turn.lead(ctx.wish);
    const scouts = yield* scoutsOf(ctx, turn);
    if (scouts.stop) return scouts;
    const hints = yield* planningHints({
      branch, task, platform: path,
      projects: scouts.selected.map((repo) => ({ repo, project: ctx.repos[repo].path, worktree: places[repo].path, head: repo === PLATFORM ? turn.left().head : places[repo].base })),
    }, (read) => lookingAt(Effect.all(scouts.selected.map((repo) =>
      asRecorded(run.id, treeOf(ctx, repo), repo === PLATFORM ? turn.left() : { branch, head: places[repo].base, dirty: 0 }))), read));
    turn.lead(hints.lead);
    let head; // the platform's commit the last checked draft stands on
    const { ciCycles, reviews: loopReviews } = loopLimits(input);
    const textOf = (draft) =>
      `## ${draft.title}\n\nCriteria:\n${bullets(draft.criteria)}\n\n` +
      draft.repos
        .map((r) => `### \`${r.repo}\`\n${r.task}\n\nDone when: ${r.done}`)
        .join("\n\n") +
      `\n\nSeams:\n${seamLines(draft.seams)}` +
      (draft.shared ? `\n\nChanged in the platform for all: ${draft.shared}` : "") +
      (draft.rest?.trim() ? `\n\nNot built by this epic, for a later one: ${draft.rest.trim()}` : "") +
      (draft.decisions?.length ? `\n\nFor the owner, left out of the plan:\n${bullets(draft.decisions)}` : "");
    const shownOf = (draft, found) => [textOf(draft), remarksOf(found), ...found.missing].filter(Boolean).join("\n\n");
    const planned = yield* planning({
      turns: PLANS,
      reviewers: (input.planReviewers ?? [{}]).map((choice) => sessionOf(settings, "plan_reviewer", choice)),
      tell,
      draft: (n, found, said) => turn(`plan-${n}`, planResult(found), n > 1
        ? `${said}\n\nGive the plan again, whole, as your result.`
        : fill(prompts.architect, {
            task, milestone, hints: hints.text, repos: about(names), digests: scouts.digests(), platform: path, branch, ciCycles, loopReviews,
            timeout: SESSION_TIMEOUT, quiet: QUIET, commits: commitsOf(EPIC, run.id, issue),
          }) + (input.begun
            ? "\n\nPlan the work that remains. Apply each owner answer to every affected task without quoting the private handoff. " +
              "Give each repository with commits or stashes to recover a task, " +
              "even if recovery is all it needs. The exception is a platform with only shared documents to recover " +
              "and no other task. Merge those changes yourself."
            : "")),
      check: ({ n, draft, open }) => Effect.gen(function* () {
        // A draft can ask who owns the work before it has a single task to route.
        if (open) return {};
        // What the architect left uncommitted is its own, and the architect gets it back. Anything later is of somebody else.
        const left = turn.left();
        const drafted = yield* step.try(`plan-head-${n}`, { returns: Schema.Struct({ head: Schema.String, refused: Schema.String }), retry: READ_RETRY, asks: true },
          Effect.flatMap(asRecorded(run.id, treeOf(ctx, PLATFORM), left), (now) => {
            const back = [unfinished(path, left, now), astray(path, now, branch)].filter(Boolean).join(" ");
            return back ? Effect.succeed({ head: now.head, refused: back })
              : Effect.map(epicChanges(places[PLATFORM], now.head, draft), (refused) => ({ head: now.head, refused }));
          }));
        if (drafted.outcome === "failed") return { stop: drafted.reason };
        ({ head } = drafted.value);
        const errors = planErrors(draft, names);
        if (drafted.value.refused) errors.push(drafted.value.refused);
        const oversized = issue && input.parent && closureError(input.parent, names, draft.rest, run.id);
        if (oversized) errors.push(oversized);
        if (errors.length) return { said: `(the workflow, not the owner) the plan cannot be run: ${errors.join("; ")}` };
        // A valid plan has a single task for each repository, including both sides of every seam.
        const added = yield* scouts.scout(draft.repos.map((r) => r.repo), head);
        return added ? { said: `The plan involves more repositories. Their scouts found:\n\n${added}`, extra: true } : {};
      }),
      review: ({ n, draft, reviewed, earlier }) => ({
        revise: "the plan",
        name: `plan-${n}`,
        session: { ...session, title: `${headline} · plan review ${reviewed}` },
        reads: { repo: path, commit: head },
        brief: fill(prompts["plan-review"], {
          task, milestone,
          repos: neighboursOf(ctx, { planned: head }),
          answers: privateHandoff([prior, ...answers].filter(Boolean).join("\n")) || "(none)",
          digests: scouts.digests(),
          plan: textOf(draft),
          waits: draft.seams.flatMap((s, i) => s.afterPrevious ? [i + 1] : []).join(", ") || "(none)",
          branch,
          ciCycles,
          loopReviews,
          timeout: SESSION_TIMEOUT,
          review: reviewed,
          reviews: PLAN_REVIEWS,
          earlier,
          quiet: QUIET,
        }),
        leads: [ctx.wish],
      }),
      ask: ({ n, limit, draft, open, found }) => Effect.gen(function* () {
        const shown = shownOf(draft, found);
        const question = planQuestion({
          turn: n, limit, subject: "the epic", open: open && runLink(run.id, "Read the question and draft in T3"),
          found,
          approve: input.approvePlan,
          about: [`## ${draft.title}`, bullets(draft.repos.map((r) => `\`${r.repo}\`: ${r.done}`)), ...found.missing].join("\n\n"),
          plan: shown,
          stop: "End the run. The platform's branch keeps what the architect committed.",
        });
        if (!question || question.stop) return question ?? {};
        const details = open ? `${open}\n\n## The plan so far\n\n${shown}` : input.parent?.plan;
        const answer = yield* owner(question, details);
        const choice = Option.getOrNull(answer)?.choice;
        const said = Option.getOrNull(answer)?.reason?.trim();
        if (choice === "answer" || said) {
          const asked = open || [question.decide, ...question.facts, details, ...Object.values(question.folded ?? {})].filter(Boolean).join("\n\n");
          answers.push(`- Asked about ${asked}\n  The owner ${{ stop: "ended the epic", approve: "approved the plan" }[choice] ?? "answered"}: ${said}`);
          // Save just this run's exchanges before another turn can stop planning.
          yield* step(`keep-answer-${n}`, { returns: Schema.Void }, planAnswersOf(run.id).keep(`plan-${n}`, answers.at(-1)));
        }
        if (choice === "stop") return { stop: "the owner ended the run at the plan" };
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
    return { plan: remarks ? { ...draft, repos: draft.repos.map((r) => ({ ...r, task: `${r.task}\n\n${remarks}` })) } : draft, outline, head };
  });
