// The architect of a program (program.mjs): the session that reads the goal, the roadmap, how the milestone before
// ended and what the owner said on the program's issue, and plans the next milestone.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARCHITECT, QUIET, REVIEW_TIMEOUT, SESSION_TIMEOUT, existingWorktree } from "./sessions.mjs";
import { Said, markRead, unread } from "./github.mjs";
import { persist } from "./persist.mjs";
import { repliesText } from "./findings.mjs";
import { PLAN_REVIEWERS, PLAN_REVIEWS, UNREVIEWED, planQuestion, remarksOf, reviewOf } from "./plan-review.mjs";
import { checkGoal, prdGoal } from "./program-completion.mjs";
import { CompletionReview, Milestone } from "./program-keys.mjs";
import { loopLimits, bullets, fill } from "./shell.mjs";
import { step } from "./step.mjs";

const { agent } = T3;
const S = Schema;

const PLANS = 3; // includes replies to the owner and corrections to the evidence

// The milestone the architect plans, from the run's context `c`; the program ends (`end`) when the owner ends it, by
// an answer or by a direction on the program's issue (`stop` of the architect), or no session gives one.
export const architect = (c) =>
  Effect.gen(function* () {
    const { input, run, n, headline, branch, issue, setup, prompts, where, previous, again, publish, end, asking } = c;
    // What the owner wrote on the program's issue since an architect last read it (`unread` of lib/github.mjs). It is
    // how the owner speaks to a program that does not stop for them. No later architect is given the comment again:
    // what of it binds the work ahead is in the roadmap, or in the record of the owner's decisions when it is one.
    const heard = issue ? yield* step.try("heard", { returns: Said }, unread(input.root, issue)) : null;
    // The comments as the architect and the reviewers of its task are given them.
    const comments =
      heard === null
        ? "(the program has no issue on GitHub)"
        : heard.outcome === "done"
          ? bullets(heard.value.map((c) => `${c.by}, ${c.at}: ${c.body}`)) || "(nothing new: what they said before is in the roadmap and the root's record of the owner's decisions)"
          : `(the issue's comments could not be read: ${heard.reason})`;

    const workspace = existingWorktree(setup.worktree, branch);
    // The milestone: one thread of the architect, which goes on for each answer of the owner.
    let milestone = null;
    let planner = null;
    let said = "";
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
      "Where the program stands": `${where}${pulls}` + (again ? `\n\nThe milestone on GitHub, with how its attempt before ended: ${again.ticket}` : ""),
    });
    const stopping = "End the program here. Its branches keep the work.";
    const sessions = PLANS + (reviewers.length > 0 ? PLAN_REVIEWS : 0); // and one per review that sends the task back
    for (let k = 1; k <= sessions && milestone === null; k++) {
      const planned = yield* persist(
        `milestone-${k}`,
        (name, more) =>
          agent.try(name, {
            ...(planner
              ? { thread: planner }
              : {
                  project: input.root,
                  workspace,
                  model: input.architect ?? ARCHITECT,
                  title: `${headline} · milestone ${n}`,
                }),
            timeout: SESSION_TIMEOUT,
            quiet: QUIET,
            returns: Milestone,
            brief:
              (planner
                ? `${said}\n\nGive your result again, whole.`
                : fill(prompts.milestone, {
                    goal: input.goal,
                    n,
                    roadmap: setup.roadmap,
                    worktree: setup.worktree,
                    branch,
                    report: previous ?? "(none: this is the first milestone)",
                    repos: bullets(Object.entries(setup.repos).map(([name, path]) => `\`${name}\`: \`${path}\``)) || "(none but the root)",
                    built: prompts[setup.loop ? "by-loop" : "by-epic"],
                    said: comments,
                    quiet: QUIET,
                  })) + more,
          }),
        { runId: run.id, who: "the architect of the milestone", cwd: input.root, issue, thread: input.thread, where },
      );
      if (planned === null) return yield* end(`the owner ended the program when the architect died. ${where}`);
      planner = planned.thread;
      if (planned.value.question) {
        const pulls = yield* publish(`ask-milestone-${k}`, false);
        const answer = yield* asking(`owner-milestone-${k}`, {
          title: `Question of the architect · ${headline}`,
          kind: "question",
          decide: `The architect of milestone ${n} needs your decision`,
          why: "the milestone cannot be planned without it, and no later one could correct a wrong guess. Nothing is built until you answer.",
          facts: [planned.value.question],
          folded: standing(pulls),
          choices: [
            { value: "answer", description: "Your answer is the reason; the architect plans again with it.", requireReason: true },
            { value: "stop", description: stopping },
          ],
        });
        if (Option.isSome(answer) && answer.value.choice === "stop") return yield* end(`the owner ended the program. ${where}`);
        said = `The owner answered: ${Option.isSome(answer) ? answer.value.reason : "(left unanswered: decide it yourself and say what you chose)"}`;
        if (Option.isSome(answer)) answers.push(`- the owner, asked by the architect "${planned.value.question}": ${answer.value.reason}`);
        continue;
      }
      const draft = planned.value;
      if (!draft.stop && (draft.done || prdGoal(input))) {
        const check = yield* step.try(`goal-${k}`, { returns: S.String }, checkGoal(c, draft));
        if (check.outcome === "failed") {
          said = `The workflow refused this plan. ${check.reason}`;
          if (k === sessions) return yield* end(`${said} ${where}`);
          continue;
        }
        if (draft.done) {
          const review = yield* agent.try(`completion-${k}`, {
            project: input.root, workspace, model: input.architect ?? ARCHITECT,
            title: `${headline} · completion review`, timeout: REVIEW_TIMEOUT, quiet: QUIET, returns: CompletionReview,
            brief: `Independently check whether the original goal is complete on the merged program branches. ` +
              `Read the goal itself (if it is the retired root PRD, read ${draft.prdSource}:PRD.md), ` +
              `the roadmap, relevant decisions, the previous report and owner comments. Inspect the program's ` +
              `milestone records for unresolved work and stand outcomes, including earlier milestones. Check every goal criterion ` +
              `against the actual cited tests or documentation and the code, and check for outstanding obligations ` +
              `and failed or unchecked QA or stand results. Do not add obligations or change QA policy. ` +
              `Return gaps as concrete unfinished work, with evidence and locations; return an empty gaps array only ` +
              `when all criteria and obligations are met and the relevant results are verified. Do not edit files.\n\n` +
              `Goal: ${input.goal}\nBranch: ${branch}\nRoadmap: ${setup.roadmap}\nRepositories:\n` +
              `${bullets(Object.entries(setup.places).map(([name, path]) => `${name}: ${path}`))}\n\n` +
              `Program issue: ${issue ?? "(none; use the roadmap and previous report)"}\n` +
              `Previous report: ${previous ?? "(none)"}\nOwner comments: ${comments}\n` +
              `Claimed coverage:\n${check.value}`,
          });
          if (review.outcome !== "done") return yield* end(`Completion review failed: ${review.reason}. ${where}`);
          if (!Array.isArray(review.value.gaps) || review.value.gaps.some((gap) => typeof gap !== "string" || !gap.trim()))
            return yield* end(`Completion review returned invalid gaps. ${where}`);
          if (review.value.gaps.length) {
            said = `The independent completion review found unfinished work. Restore the goal if retired and plan these gaps:\n\n${bullets(review.value.gaps)}`;
            if (k === sessions) return yield* end(`${said} ${where}`);
            continue;
          }
          milestone = { ...draft, note: [draft.note.trim(), check.value, ...found.missing].join("\n\n") };
          break;
        }
      }
      if (reviewed < PLAN_REVIEWS && reviewers.length > 0 && !draft.stop) {
        reviewed++;
        if (draft.replies?.length) earlier += `\n\nWhat the architect did not take:\n\n${repliesText(draft.replies)}`;
        const review = yield* reviewOf({
          name: `milestone-${k}`,
          run,
          planner,
          folder: join(tmpdir(), `program-${run.id.slice(0, 8)}`),
          reviewers,
          reviewed,
          found,
          session: {
            project: input.root,
            workspace,
            title: `${headline} · milestone ${n} review ${reviewed}`,
            quiet: QUIET,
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
            stand:
              `\`qa\`: ${draft.qa === true}. \`e2e\`: ` +
              (draft.e2e ? `to write: ${draft.e2e.write.trim() || "(nothing)"}; to run: ${draft.e2e.run.join(", ") || "(none)"}` : "(none asked for)"),
            decisions: draft.decisions?.length ? bullets(draft.decisions) : "(none)",
            said: [comments, ...answers].join("\n"),
            note: draft.note.trim() || "(none)",
            ciCycles,
            loopReviews,
            review: reviewed,
            reviews: PLAN_REVIEWS,
            earlier,
            quiet: QUIET,
          }),
        });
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
        setup.loop && !draft.stop
          ? planQuestion({
              found,
              replies: draft.replies,
              approve: input.epic?.approvePlan,
              about: [`## Milestone ${n}: ${draft.title}`, draft.note.trim(), ...found.missing].filter(Boolean).join("\n\n"),
              plan: task,
              stop: stopping,
            })
          : null;
      if (question) {
        const pulls = yield* publish(`ask-plan-${k}`, false);
        const answer = yield* asking(`owner-plan-${k}`, {
          ...question,
          title: `${question.title}: milestone ${n} · ${headline}`,
          folded: { ...question.folded, ...standing(pulls) },
        });
        // A question withdrawn unanswered: the plan stands approved, as an epic's does.
        const choice = Option.isSome(answer) ? answer.value.choice : "approve";
        if (choice === "stop") return yield* end(`the owner ended the program at the plan of milestone ${n}. ${where}`);
        if (choice === "answer") {
          // The owner has spoken on what stood: the next plan is not held to it again.
          found = { ...found, findings: found.findings.filter((f) => f.weight !== "blocking") };
          said = `The owner answered: ${answer.value.reason}`;
          answers.push(`- the owner, shown this plan of the milestone:\n<plan>\n${draft.title}\n\n${draft.task}\n</plan>\n  answered: ${answer.value.reason}`);
          continue;
        }
      }
      milestone = { ...draft, task, note: [draft.note, ...found.missing].filter(Boolean).join("\n\n") };
    }
    if (milestone === null) return yield* end(`no milestone after ${sessions} sessions of the architect. ${where}`);
    // Marked only now: a comment read by a session that gave no result is read again by the next run.
    if (heard?.outcome === "done" && heard.value.length > 0)
      yield* step("seen", { returns: S.Number }, markRead(input.root, heard.value.map((c) => c.id)));
    if (milestone.stop) return yield* end(`the owner directed the program to stop: ${milestone.stop}\n\n${milestone.note}\n\n${where}`);
    return milestone;
  });
