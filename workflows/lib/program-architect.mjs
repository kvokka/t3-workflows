// The architect of a program (program.mjs): the session that reads the goal, the roadmap, how the milestone before
// ended and what the owner said on the program's issue, and plans the next milestone.
import { attempt, commitsOf } from "./brief.mjs";
import { PLAN_REVIEWERS, ARCHITECT, QUIET, REVIEW_TIMEOUT, SESSION_TIMEOUT, existingWorktree } from "./sessions.mjs";
import { COMMENT_BATCH, Said, acknowledge, revision, unread } from "./github.mjs";
import { planningHints } from "./lessons.mjs";
import { planningOf, programChanges } from "./plan-changes.mjs";
import { oneShot, persist } from "./persist.mjs";
import { repliesText } from "./findings.mjs";
import { PLAN_REVIEWS, UNREVIEWED, answered, resolved, planQuestion, remarksOf, reviewOf } from "./plan-review.mjs";
import { Goal, checkGoal, finalGate, prdGoal, verifyGoal } from "./program-completion.mjs";
import { completionReview, milestonePlan, milestoneResult, PROGRAM } from "./program-keys.mjs";
import { loopLimits, bullets, fill, publicStep, runLink } from "./shell.mjs";
import { READ_RETRY, step } from "./step.mjs";

const S = Schema;

const PLANS = 3; // includes replies to the owner and corrections to the evidence

// Keep replies in chronological order. A quoted line cannot introduce a new speaker.
const commentText = (messages) => bullets(messages.map(({ by, owner, at, lastEditedAt, body, whole }) =>
  `[${owner ? "owner" : "information only"}] ${by}, ${lastEditedAt ? `edited ${lastEditedAt}` : at}: ${JSON.stringify(body)}` +
  (whole ? `\n  Read this comment in full at \`${whole}\` before acting. The same authority applies to the whole file.` : "")));

// The milestone the architect plans, from the run's context `c`; the program ends (`end`) when the owner ends it, by
// an answer or by a direction on the program's issue (`stop` of the architect), or no session gives one.
export const architect = (c) =>
  Effect.gen(function* () {
    const { input, run, n, headline, branch, issue, setup, prompts, where, previous, again, publish, land, end, asking } = c;
    const prd = prdGoal(input);
    const restore = prd ? " Restore the goal if retired and work remains." : "";
    const shown = new Set();
    const read = (name) => step(name, { returns: Said, retry: READ_RETRY }, unread(input.root, issue, run.id, shown));
    const initial = issue ? yield* read("heard") : { comments: [], remaining: 0 };
    const messages = [...initial.comments];
    for (const message of messages) shown.add(revision(message));
    const comments = () => !issue ? "(the program has no issue on GitHub)"
      : commentText(messages) || "(nothing new: what they said before is in the roadmap and the root's record of the owner's decisions)";

    const workspace = existingWorktree(setup.worktree, branch);
    const hints = yield* planningHints({
      branch, task: input.goal, root: setup.loop ? undefined : setup.worktree,
      projects: Object.entries(setup.places).map(([repo, worktree]) => ({ repo, project: setup.repos[repo] ?? input.root, worktree })),
    });
    // The milestone: one thread of the architect, which goes on for each answer of the owner.
    let milestone = null, heads;
    const tell = { runId: run.id, cwd: input.root, issue, thread: input.thread, where };
    let planner = null;
    let said = "";
    const reconsider = (batch) => {
      if (!batch?.comments.length) return false;
      for (const message of batch.comments) shown.add(revision(message));
      messages.push(...batch.comments);
      said = `Reconsider completion in light of these issue comments.${restore}\n\n${commentText(batch.comments)}`;
      return true;
    };
    // Where a review loop builds the milestone with no epic between, the milestone's task is reviewed as an epic's
    // plan is (lib/plan-review.mjs), by `planReviewers` of the epics' input: nothing else reads it before it is built.
    const { ciCycles, reviews: loopReviews } = loopLimits(input.epic);
    const reviewers = setup.loop ? (input.epic?.planReviewers ?? PLAN_REVIEWERS) : [];
    // An epic's input is checked by the epic; here nothing else reads it, and one model in place of a list would run no review.
    if (!Array.isArray(reviewers)) return yield* end(`\`epic.planReviewers\` of the program's input is no list of models ([]: no review). ${where}`);
    let reviewed = 0; // the rounds of review the milestone had
    let earlier = "(none: this is the first review)"; // what the reviews before found, and the architect's replies
    let found = UNREVIEWED;
    const answers = []; // what the owner answered the architect in T3 on this milestone, for the reviewers
    // Where the program stands, at the end of a question; `pulls`: its pull requests.
    const standing = (pulls) => ({
      "Where the program stands": `${runLink(run.id, "Program in T3")}${pulls}` + (again ? `\n\nThe milestone on GitHub, with how its attempt before ended: ${again.ticket}` : ""),
    });
    const stopping = "End the program here. Its branches keep the work.";
    const sessions = PLANS + (reviewers.length > 0 ? PLAN_REVIEWS : 0) + Math.ceil(initial.remaining / COMMENT_BATCH);
    for (let k = 1; k <= sessions && milestone === null; k++) {
      const planned = yield* persist(
        `milestone-${k}`,
        (name, more, correction) =>
          attempt(run.id, name, {
            writes: true,
            ...(correction || planner
              ? { thread: correction ?? planner }
              : {
                  project: input.root,
                  workspace,
                  model: input.architect ?? ARCHITECT,
                  title: `${headline} · milestone ${n}`,
                }),
            timeout: SESSION_TIMEOUT,
            quiet: QUIET,
            returns: milestoneResult(prd, found),
            brief: correction ? more :
              (planner
                ? `${said}\n\nGive your result again, whole.`
                : fill(prompts.milestone, {
                    goal: input.goal,
                    prd: prd ? fill(prompts.prd, { base: setup.bases.root }) : "",
                    hints,
                    n,
                    roadmap: setup.roadmap,
                    worktree: setup.worktree,
                    branch,
                    report: previous ?? "(none: this is the first milestone)",
                    repos: bullets(Object.entries(setup.repos).map(([name, path]) => `\`${name}\`: \`${path}\``)) || "(none but the root)",
                    built: prompts[setup.loop ? "by-loop" : "by-epic"],
                    said: comments(),
                    quiet: QUIET,
                    commits: commitsOf(PROGRAM, run.id, issue),
                  })) + more,
          }),
        { ...tell, who: "the architect of the milestone" },
      );
      const files = yield* step(`plan-files-${k}`, { returns: S.Struct({ heads: S.Record(S.String, S.String), refused: S.String }), retry: READ_RETRY },
        programChanges(setup, branch, prd, planned?.value.done));
      ({ heads } = files);
      if (planned === null) return yield* end(`the owner ended the program or withdrew the question when the architect gave no result. ${where}`);
      planner = planned.thread;
      found = answered(found, planned.value);
      // Nothing is asked, reviewed or built on files planning may not change: the architect restores them first.
      if (files.refused) {
        said = `The workflow refused this plan. ${files.refused}`;
        if (k === sessions) return yield* end(`${said} ${where}`, undefined, publicStep(run.id, `plan-files-${k}`, "Planning changed files it may not"));
        continue;
      }
      const open = planned.value.question?.trim();
      if (open) {
        const question = planQuestion({ turn: k, limit: sessions, open, subject: `milestone ${n}`, stop: stopping });
        if (question.stop) return yield* end(`${question.stop} ${where}`);
        const pulls = yield* publish(`ask-milestone-${k}`);
        const answer = yield* asking(`owner-milestone-${k}`, {
          ...question, title: `${question.title} · ${headline}`, folded: standing(pulls),
        }, where);
        if (Option.isSome(answer) && answer.value.choice === "stop") return yield* end(`the owner ended the program. ${where}`);
        said = `The owner answered: ${Option.isSome(answer) ? answer.value.reason : "(left unanswered: decide it yourself and say what you chose)"}`;
        if (Option.isSome(answer)) answers.push(`- the owner, asked by the architect "${open}": ${answer.value.reason}`);
        continue;
      }
      const draft = planned.value;
      if (draft.stop?.trim()) {
        milestone = draft;
        break;
      }
      if (draft.done && issue && reconsider(yield* read(`heard-plan-${k}`))) continue;
      if (draft.done && again) {
        said = `Milestone ${n} is still open at ${again.ticket}. Plan it again, including verification of any work already on ${branch}.${restore}`;
        if (k === sessions) return yield* end(`${said} ${where}`, undefined, said);
        continue;
      }
      if (draft.done || prd) {
        const check = yield* step.try(`goal-${k}`, { returns: Goal, retry: READ_RETRY }, checkGoal(c, draft, heads));
        if (check.outcome === "failed") {
          said = `The workflow refused this plan. ${check.reason}`;
          if (k === sessions) return yield* end(`${said} ${where}`, undefined, publicStep(run.id, `goal-${k}`, "Goal evidence check failed"));
          continue;
        }
        if (draft.done) {
          const { prdDiff, ...goal } = check.value;
          const gate = yield* finalGate(c, goal, `goal-ci-${k}`);
          if (gate.outcome === "failed") {
            said = `The workflow refused completion. ${gate.reason}${restore}`;
            if (k === sessions) return yield* end(`${said} ${where}`, undefined, publicStep(run.id, gate.step, "Final CI failed"));
            continue;
          }
          const review = yield* oneShot(run.id, `completion-${k}`, {
            project: input.root,
            workspace,
            model: input.architect ?? ARCHITECT,
            title: `${headline} · completion review`,
            timeout: REVIEW_TIMEOUT,
            quiet: QUIET,
            returns: completionReview(prdDiff),
            brief: fill(prompts.completion, {
              goal: input.goal,
              source: prd ? `Read the goal at the program start (\`${setup.bases.root}:PRD.md\`) and before retirement (\`${draft.prdSource}:PRD.md\`).` +
                (prdDiff ? `\n\n<goal-diff>\n${prdDiff}\n</goal-diff>` : " They match.") : "",
              branch,
              roadmap: setup.roadmap,
              issue: issue ?? "(none available)",
              repos: bullets(Object.entries(setup.places).map(([name, path]) => `${name}: ${path} at ${goal.heads[name]}`)),
              report: previous ?? "(none)",
              comments: [comments(), ...answers].join("\n"),
              note: draft.note,
              coverage: goal.coverage,
            }),
          });
          if (review.outcome !== "done") return yield* end(`Completion review failed: ${review.notice} ${where}`);
          if (review.value.gaps.length) {
            said = `The independent completion review found unfinished work. Plan these gaps.${restore}\n\n${bullets(review.value.gaps)}`;
            if (k === sessions) return yield* end(`${said} ${where}`, undefined, publicStep(run.id, `completion-${k}`, "Goal review found gaps"));
            continue;
          }
          if (issue && reconsider(yield* read(`heard-review-${k}`))) continue;
          const note = [draft.note.trim(), goal.coverage, ...found.missing].join("\n\n");
          const delivery = yield* land(goal, note, k, shown, messages);
          if (reconsider(delivery.pending)) continue;
          milestone = { ...draft, pulls: delivery.pulls, note };
          break;
        }
      }
      const execution = setup.loop && milestonePlan(input, draft);
      if (reviewed < PLAN_REVIEWS && reviewers.length > 0) {
        reviewed++;
        if (found.replies?.length) earlier += `\n\nWhat the architect did not take:\n\n${repliesText(found.replies)}`;
        const review = yield* reviewOf({
          revise: "the task and roadmap",
          name: `milestone-${k}`,
          tell,
          reviewers,
          reviewed,
          found,
          session: {
            project: input.root,
            workspace,
            title: `${headline} · milestone ${n} review ${reviewed}`,
          },
          brief: fill(prompts["plan-review"], {
            goal: input.goal,
            n,
            roadmap: setup.roadmap,
            worktree: setup.worktree,
            branch,
            report: previous ?? "(none: this is the first milestone)",
            title: draft.title,
            task: draft.task,
            execution,
            said: [comments(), ...answers].join("\n"),
            note: draft.note.trim() || "(none)",
            ciCycles,
            loopReviews,
            review: reviewed,
            reviews: PLAN_REVIEWS,
            earlier,
            quiet: QUIET,
          }),
        });
        if (review.stop) return yield* end(`${review.stop} ${where}`);
        found = review.found;
        if (review.back) {
          ({ earlier, said } = review.back);
          continue;
        }
      }
      // What the reviewers left goes with the task to its builders, and with it onto the milestone's issue.
      const task = [draft.task, remarksOf(found)].filter(Boolean).join("\n\n");
      // The architect's dispute with its reviewers, or `approvePlan` of the epics' input, in a root that is the only
      // repository: no epic puts a plan before the owner there, and the milestone's task is the plan its loop builds.
      const question =
        setup.loop
          ? planQuestion({
              turn: k, limit: sessions, found,
              approve: input.epic?.approvePlan,
              about: [`## Milestone ${n}: ${draft.title}`, draft.note.trim(), ...found.missing].filter(Boolean).join("\n\n"),
              plan: task,
              stop: stopping,
            })
          : null;
      if (question) {
        const pulls = yield* publish(`ask-plan-${k}`);
        const answer = yield* asking(`owner-plan-${k}`, {
          ...question,
          title: `${question.title}: milestone ${n} · ${headline}`,
          folded: { ...question.folded, ...standing(pulls) },
        }, `${execution}\n\n${where}`);
        // A question withdrawn unanswered: the plan stands approved, as an epic's does.
        const choice = Option.isSome(answer) ? answer.value.choice : "approve";
        if (choice === "stop") return yield* end(`the owner ended the program at the plan of milestone ${n}. ${where}`);
        if (choice === "answer") {
          // The owner has spoken on what stood: the next plan is not held to it again.
          found = resolved(found);
          said = `The owner answered: ${answer.value.reason}`;
          answers.push(`- the owner, shown this plan of the milestone:\n<plan>\n${draft.title}\n\n${task}\n\n${execution}\n</plan>\n  answered: ${answer.value.reason}`);
          continue;
        }
      }
      milestone = { ...draft, task, note: [draft.note, ...found.missing].filter(Boolean).join("\n\n") };
    }
    if (milestone === null) return yield* end(`no milestone after ${sessions} sessions of the architect. ${where}`);
    yield* step("accept-plan", { returns: S.Void }, Effect.andThen(verifyGoal(c, { heads }),
      milestone.done || milestone.stop?.trim() ? planningOf(branch).delete : Effect.void));
    // Marked only now: a comment read by a session that gave no result is read again by the next run.
    if (!milestone.done && shown.size) yield* step("seen", { returns: S.Number }, acknowledge(input.root, messages));
    if (milestone.stop?.trim()) return yield* end(`the owner directed the program to stop: ${milestone.stop.trim()}\n\n${milestone.note}\n\n${where}`);
    return { ...milestone, heads };
  });
