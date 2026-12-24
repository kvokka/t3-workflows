// The architect of a program (program.mjs): the session that reads the goal, the roadmap, how the milestone before
// ended and what the owner said on the program's issue, and plans the next milestone.
import { commitsOf } from "../sessions/brief.mjs";
import { PLAN_REVIEWERS, ARCHITECT, QUIET, REVIEW_TIMEOUT, existingWorktree } from "../settings/roles.mjs";
import { COMMENT_BATCH, Said, acknowledge, revision, unread } from "../github/github.mjs";
import { planningHints } from "../hints/hints.mjs";
import { planningOf, programChanges } from "../planning/changes.mjs";
import { oneShot } from "../sessions/persist.mjs";
import { PLAN_REVIEWS, architectOf, planQuestion, planning, remarksOf } from "../planning/review.mjs";
import { Goal, checkGoal, finalGate, prdGoal, verifyGoal } from "./completion.mjs";
import { completionReview, milestonePlan, milestoneResult, PROGRAM } from "./keys.mjs";
import { loopLimits } from "../runs/results.mjs";
import { bullets, fill } from "../sessions/prompts.mjs";
import { publicStep, runLink } from "../engine/shell.mjs";
import { READ_RETRY, step } from "../engine/step.mjs";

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
    const initial = yield* read("heard");
    const messages = [...initial.comments];
    for (const message of messages) shown.add(revision(message));
    const comments = () =>
      commentText(messages) || "(nothing new: what they said before is in the roadmap and the root's record of the owner's decisions)";

    const workspace = existingWorktree(setup.worktree, branch);
    const hints = yield* planningHints({
      branch, task: input.goal, root: setup.loop ? undefined : setup.worktree,
      projects: Object.entries(setup.places).map(([repo, worktree]) => ({ repo, project: setup.repos[repo] ?? input.root, worktree })),
    });
    // The milestone: one thread of the architect, which goes on for each answer of the owner.
    const tell = { runId: run.id, cwd: input.root, issue, thread: input.thread, where };
    const turn = architectOf(tell, "the architect of the milestone",
      { project: input.root, workspace, model: input.architect ?? ARCHITECT, title: `${headline} · milestone ${n}` });
    let files; // the heads planning left and the files it may not change, by the last draft
    const reconsider = (batch) => {
      if (!batch?.comments.length) return null;
      for (const message of batch.comments) shown.add(revision(message));
      messages.push(...batch.comments);
      return { said: `Reconsider completion in light of these issue comments.${restore}\n\n${commentText(batch.comments)}` };
    };
    // What the workflow refuses goes back to the architect, and ends the program where it has no turn left.
    const back = (last, said, notice) => last ? { stop: said, notice } : { said };
    // Where a review loop builds the milestone with no epic between, the milestone's task is reviewed as an epic's
    // plan is (lib/plan-review.mjs), by `planReviewers` of the epics' input: nothing else reads it before it is built.
    const { ciCycles, reviews: loopReviews } = loopLimits(input.epic);
    const reviewers = setup.loop ? (input.epic?.planReviewers ?? PLAN_REVIEWERS) : [];
    // An epic's input is checked by the epic; here nothing else reads it, and one model in place of a list would run no review.
    if (!Array.isArray(reviewers)) return yield* end(`\`epic.planReviewers\` of the program's input is no list of models ([]: no review). ${where}`);
    const answers = []; // what the owner answered the architect in T3 on this milestone, for the reviewers
    const execution = (draft) => setup.loop && milestonePlan(input, draft);
    // What the reviewers left goes with the task to its builders, and with it onto the milestone's issue.
    const taskOf = (draft, found) => [draft.task, remarksOf(found)].filter(Boolean).join("\n\n");
    const planned = yield* planning({
      turns: PLANS + Math.ceil(initial.remaining / COMMENT_BATCH),
      reviewers,
      tell,
      draft: (k, found, said) => Effect.gen(function* () {
        const draft = yield* turn(`milestone-${k}`, milestoneResult(prd, found), k > 1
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
            }));
        files = yield* step(`plan-files-${k}`, { returns: S.Struct({ heads: S.Record(S.String, S.String), refused: S.String }), retry: READ_RETRY },
          programChanges(setup, branch, prd, draft?.done));
        return draft;
      }),
      check: ({ n: k, last, draft, open, found }) => Effect.gen(function* () {
        // Nothing is asked, reviewed or built on files planning may not change: the architect restores them first.
        if (files.refused) return back(last, `The workflow refused this plan. ${files.refused}`, publicStep(run.id, `plan-files-${k}`, "Planning changed files it may not"));
        if (open) return {};
        if (draft.stop?.trim()) return { plan: draft };
        let heard = draft.done && reconsider(yield* read(`heard-plan-${k}`));
        if (heard) return heard;
        if (draft.done && again) {
          const said = `Milestone ${n} is still open at ${again.ticket}. Plan it again, including verification of any work already on ${branch}.${restore}`;
          return back(last, said, said);
        }
        if (!draft.done && !prd) return {};
        const goal = yield* step.try(`goal-${k}`, { returns: Goal, retry: READ_RETRY }, checkGoal(c, draft, files.heads));
        if (goal.outcome === "failed") return back(last, `The workflow refused this plan. ${goal.reason}`, publicStep(run.id, `goal-${k}`, "Goal evidence check failed"));
        if (!draft.done) return {};
        const { prdDiff, ...reached } = goal.value;
        const gate = yield* finalGate(c, reached, `goal-ci-${k}`);
        if (gate.outcome === "failed") return back(last, `The workflow refused completion. ${gate.reason}${restore}`, publicStep(run.id, gate.step, "Final CI failed"));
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
            issue,
            repos: bullets(Object.entries(setup.places).map(([name, path]) => `${name}: ${path} at ${reached.heads[name]}`)),
            report: previous ?? "(none)",
            comments: [comments(), ...answers].join("\n"),
            note: draft.note,
            coverage: reached.coverage,
          }),
        });
        if (review.outcome !== "done") return { stop: `Completion review failed: ${review.notice}` };
        if (review.value.gaps.length)
          return back(last, `The independent completion review found unfinished work. Plan these gaps.${restore}\n\n${bullets(review.value.gaps)}`,
            publicStep(run.id, `completion-${k}`, "Goal review found gaps"));
        heard = reconsider(yield* read(`heard-review-${k}`));
        if (heard) return heard;
        const note = [draft.note.trim(), reached.coverage, ...found.missing].join("\n\n");
        const delivery = yield* land(reached, note, k, shown, messages);
        return reconsider(delivery.pending) ?? { plan: { ...draft, pulls: delivery.pulls, note } };
      }),
      review: ({ n: k, draft, reviewed, earlier }) => ({
        revise: "the task and roadmap",
        name: `milestone-${k}`,
        session: { project: input.root, workspace, title: `${headline} · milestone ${n} review ${reviewed}` },
        brief: fill(prompts["plan-review"], {
          goal: input.goal,
          n,
          roadmap: setup.roadmap,
          worktree: setup.worktree,
          branch,
          report: previous ?? "(none: this is the first milestone)",
          title: draft.title,
          task: draft.task,
          execution: execution(draft),
          said: [comments(), ...answers].join("\n"),
          note: draft.note.trim() || "(none)",
          ciCycles,
          loopReviews,
          review: reviewed,
          reviews: PLAN_REVIEWS,
          earlier,
          quiet: QUIET,
        }),
      }),
      // The architect's question; or its dispute with its reviewers, or `approvePlan` of the epics' input, in a root
      // that is the only repository: no epic puts a plan before the owner there, and the milestone's task is the plan
      // its loop builds.
      ask: ({ n: k, limit, draft, open, found }) => Effect.gen(function* () {
        const task = taskOf(draft, found);
        const question = (open || setup.loop) && planQuestion({
          turn: k, limit, open, subject: `milestone ${n}`, found,
          approve: input.epic?.approvePlan,
          about: [`## Milestone ${n}: ${draft.title}`, draft.note.trim(), ...found.missing].filter(Boolean).join("\n\n"),
          plan: task,
          stop: "End the program here. Its branches keep the work.",
        });
        if (!question || question.stop) return question || {};
        const what = open ? "milestone" : "plan";
        const pulls = yield* publish(`ask-${what}-${k}`);
        const answer = yield* asking(`owner-${what}-${k}`, {
          ...question,
          title: `${question.title}${open ? "" : `: milestone ${n}`} · ${headline}`,
          // Where the program stands, at the end of the question.
          folded: {
            ...question.folded,
            "Where the program stands": `${runLink(run.id, "Program in T3")}${pulls}` + (again ? `\n\nThe milestone on GitHub, with how its attempt before ended: ${again.ticket}` : ""),
          },
        }, open ? where : `${execution(draft)}\n\n${where}`);
        const choice = Option.getOrNull(answer)?.choice;
        if (choice === "stop") return { stop: open ? "the owner ended the program." : `the owner ended the program at the plan of milestone ${n}.` };
        if (choice === "answer") answers.push(open
          ? `- the owner, asked by the architect "${open}": ${answer.value.reason}`
          : `- the owner, shown this plan of the milestone:\n<plan>\n${draft.title}\n\n${task}\n\n${execution(draft)}\n</plan>\n  answered: ${answer.value.reason}`);
        // A question withdrawn unanswered: the architect decides its own, and a plan stands approved, as an epic's does.
        return open || choice === "answer" ? { answer } : {};
      }),
    });
    if (planned.stop) return yield* end(`${planned.stop} ${where}`, undefined, planned.notice);
    if (planned.limit) return yield* end(`no milestone after ${planned.limit} sessions of the architect. ${where}`);
    const { draft, found } = planned;
    const milestone = planned.plan ?? { ...draft, task: taskOf(draft, found), note: [draft.note, ...found.missing].filter(Boolean).join("\n\n") };
    const { heads } = files;
    yield* step("accept-plan", { returns: S.Void }, Effect.andThen(verifyGoal(c, { heads }),
      milestone.done || milestone.stop?.trim() ? planningOf(branch).delete : Effect.void));
    // Marked only now: a comment read by a session that gave no result is read again by the next run.
    if (!milestone.done && shown.size) yield* step("seen", { returns: S.Number }, acknowledge(input.root, messages));
    if (milestone.stop?.trim()) return yield* end(`the owner directed the program to stop: ${milestone.stop.trim()}\n\n${milestone.note}\n\n${where}`);
    return { ...milestone, heads };
  });
