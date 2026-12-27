// The architect of a program: the session that reads the goal, the roadmap, how the milestone before
// ended and what the owner said on the program's issue, and plans the next milestone.
import { publicStep, runLink } from "../engine/links.mjs";
import { READ_RETRY, step } from "../engine/step.mjs";
import { bullets, fill } from "../engine/text.mjs";
import { acknowledge, COMMENT_BATCH, ownRecords, revision, Said, unread, withdrawnFrom } from "../github/comments.mjs";
import { requested } from "../github/issues.mjs";
import { planningHints } from "../hints/hints.mjs";
import { planningOf, programChanges } from "../planning/changes.mjs";
import { architectOf, PLAN_REVIEWS, planning, planQuestion, remarksOf } from "../planning/review.mjs";
import { goalPath, ROADMAP } from "../project/goal.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { sessionsIn } from "../project/principles.mjs";
import { asLeft, asRecorded, lookingAt, onBranch, unlessMoved, whileThere } from "../runs/ownership.mjs";
import { loopLimits } from "../runs/results.mjs";
import { PROGRAM } from "../runs/runs.mjs";
import { scriptsOf } from "../runs/worktrees.mjs";
import { commitsOf } from "../sessions/brief.mjs";
import { existingWorktree, QUIET, REVIEW_TIMEOUT } from "../sessions/limits.mjs";
import { oneShot } from "../sessions/persist.mjs";
import { presetOf } from "../settings/roles.mjs";
import { sessionOf } from "../settings/run.mjs";
import { checkGoal, finalGate, Goal, openGoal, prdGoal, verifyGoal } from "./completion.mjs";
import { answersOf, completionReview, milestonePlan, milestoneResult } from "./keys.mjs";
import { milestonesOf } from "./told.mjs";

const S = Schema;

const PLANS = 3; // includes replies to the owner and corrections to the evidence

// Keep replies in chronological order. A quoted line cannot introduce a new speaker.
const commentText = (messages) => bullets(messages.map(({ by, at, lastEditedAt, body, whole }) =>
  `${by}, ${lastEditedAt ? `edited ${lastEditedAt}` : at}: ${JSON.stringify(body)}` +
  (whole ? `\n  Read this comment in full at \`${whole}\` before acting.` : "")));

// The milestone the architect plans, from the run's context `c`. The program ends (`end`) when the owner ends it, by
// an answer or by a direction on the program's issue (`stop` of the architect), or no session gives one.
export const architect = (c) =>
  Effect.gen(function* () {
    const { input, run, settings, id, refs, n, headline, branch, issue, setup, prompts, where, previous, again, publish, land, end, asking, accept, endIfClosed } = c;
    const prd = prdGoal(input);
    const restore = prd ? " Restore the goal if retired and work remains." : "";
    const shown = new Map();
    const read = (name) => step(name, { returns: Said, retry: READ_RETRY }, unread(input.project, issue, run.id, shown));
    const messages = [];
    const hear = ({ comments }) => {
      messages.push(...comments);
      for (const { id, digest } of comments) shown.set(id, digest);
    };
    const initial = yield* read("heard");
    hear(initial);
    const NOTHING = "(nothing new: what they said before is in the roadmap and the recorded decisions)";
    const comments = () => commentText(messages) || NOTHING;
    // These comments in a brief. Since the run read them, somebody can have lost the trust or deleted one.
    const wordsOf = (some) => some.length ? {
      what: "words", text: commentText(some),
      now: () => Effect.map(withdrawnFrom(input.project, issue, some), (gone) => commentText(some.filter((message) => !gone.includes(revision(message)))) || NOTHING),
    } : undefined;

    const start = { branch, head: setup.heads[PLATFORM], dirty: 0 };
    // A milestone that needs a stand writes its scripts where there are none, so the architect is told their contract.
    const stands = yield* step("stands", { returns: S.Boolean, retry: READ_RETRY },
      whileThere(asRecorded(run.id, { worktree: setup.worktree, creator: branch }, start), Effect.map(scriptsOf(setup.worktree, start.head), (scripts) => scripts.some(({ name }) => name === "stack-up"))));
    const session = { project: input.project, refs };
    const hints = yield* planningHints({
      branch, task: input.goal, platform: setup.loop ? undefined : setup.worktree,
      projects: Object.entries(setup.places).map(([repo, worktree]) => ({ repo, project: setup.repos[repo] ?? input.project, worktree, head: setup.heads[repo] })),
    }, (read) => lookingAt(Effect.all(Object.entries(setup.places).map(([repo, worktree]) =>
      asRecorded(run.id, { worktree, creator: branch }, { branch, head: setup.heads[repo], dirty: 0 }))), read));
    // The milestone: one thread of the architect, which goes on for each answer of the owner.
    // What the owner answered in T3 on this milestone, for the reviewers and for the run that plans it again.
    const before = yield* step("answers", { returns: S.NullOr(S.String), retry: READ_RETRY }, answersOf(branch, n).told);
    const answers = before ? [before] : [];
    const keep = (name, answer) => {
      answers.push(answer);
      return step(`${name}/kept`, { returns: S.Void }, answersOf(branch, n).keep(`${run.id}/${name}`, answer));
    };
    const tell = { runId: run.id, cwd: input.project, issue, thread: input.thread, where, endIfClosed,
      heard: (name, word) => keep(name, `- the owner, after a session gave no result: ${word}`) };
    const beside = Object.fromEntries(Object.entries(setup.places).filter(([repo]) => repo !== PLATFORM).map(([repo, path]) => [path, { branch, head: setup.heads[repo], dirty: 0 }]));
    const turn = architectOf(tell, "the architect of the milestone",
      { ...session, workspace: existingWorktree(setup.worktree, branch), ...sessionOf(settings, "architect"), title: `${headline} · milestone ${n}`,
        checkout: { worktree: setup.worktree, branch, creator: branch, at: { ...start, beside } },
        next: sessionsIn(settings, presetOf, { ...input, workflow: PROGRAM, alone: setup.loop }) });
    turn.lead(hints.lead);
    const goal = requested(input.project, run.id, { issue, people: input.writers, text: input.goal });
    turn.lead(goal);
    turn.lead(wordsOf([...messages]));
    // Forgets the comments that no session of the architect got. Whoever is back on the list by then has them in a later read.
    const forgetWithheld = () => {
      const got = messages.filter((message) => turn.told().some((text) => text.includes(commentText([message]))));
      messages.splice(0, Infinity, ...got);
      shown.clear();
      for (const { id, digest } of got) shown.set(id, digest);
    };
    let files; // the heads planning left and the files it may not change, by the last draft
    const reconsider = (batch) => {
      if (!batch?.comments.length) return null;
      hear(batch);
      turn.lead(wordsOf(batch.comments));
      return { said: `Reconsider completion in light of these issue comments.${restore}\n\n${commentText(batch.comments)}` };
    };
    // What the workflow refuses goes back to the architect, and ends the program where it has no turn left.
    const back = (last, said, notice) => last ? { stop: said, notice } : { said };
    // Where a review loop builds the milestone with no epic between, the milestone's task is reviewed as an epic's
    // plan is: nothing else reads it before it is built.
    const { ciCycles, reviews: loopReviews } = loopLimits(input);
    const reviewers = setup.loop ? (input.planReviewers ?? [{}]).map((choice) => sessionOf(settings, "plan_reviewer", choice)) : [];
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
              prd: prd ? fill(prompts.prd, { base: setup.bases[PLATFORM] }) : "",
              hints: hints.text,
              n,
              roadmap: ROADMAP,
              worktree: setup.worktree,
              branch,
              report: previous ?? "(none: this is the first milestone)",
              repos: bullets(Object.entries(setup.repos).map(([name, path]) => `\`${name}\`: \`${path}\``)) || "(none but this one)",
              built: prompts[setup.loop ? "by-loop" : "by-epic"],
              stand: stands ? "" : prompts.stand,
              said: [comments(), ...answers].join("\n"),
              quiet: QUIET,
              commits: commitsOf(PROGRAM, run.id, issue),
            }));
        if (!draft) return draft; // the owner ended the run, whatever the last session left
        forgetWithheld();
        files = yield* step(`plan-files-${k}`, { returns: S.Struct({ heads: S.Record(S.String, S.String), refused: S.String, lost: S.Boolean }), retry: READ_RETRY },
          Effect.flatMap(programChanges({ ...setup, goalFile: goalPath(input.project, input.goal) }, branch, turn.left(), prd, draft.done, run.id), ({ heads, refused }) =>
            // If a retry uncovers unfinished work after retirement, the next planner still needs the goal. So does one after a planner that moved its file.
            // A question or a stop needs none, and only a goal that is there goes to origin.
            Effect.map(draft.done ? Effect.succeed("") : openGoal(c, heads[PLATFORM]), (lost) =>
              ({ heads, refused: refused || (draft.question?.trim() || draft.stop?.trim() ? "" : lost), lost: !!lost }))));
        // Nothing else of the branch goes to origin, such as what this refuses or somebody commits meanwhile. A claim that the goal is reached
        // has checks of its own ahead, and `land` then publishes its commits.
        if (!files.refused && !files.lost && !draft.done) accept?.(files.heads);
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
        if (!draft.done) return {};
        const there = Effect.all(Object.entries(setup.places).map(([repo, worktree]) => asLeft(run.id, onBranch({ worktree, branch, creator: branch }, files.heads[repo]))));
        const reaches = yield* step.try(`goal-${k}`, { returns: Goal, retry: READ_RETRY, asks: true }, unlessMoved(there, checkGoal(c, draft, files.heads)));
        if (reaches.outcome === "failed") return back(last, `The workflow refused this plan. ${reaches.reason}`, publicStep(run.id, `goal-${k}`, "Goal evidence check failed"));
        const { prdDiff, ...reached } = reaches.value;
        const gate = yield* finalGate(c, reached, `goal-ci-${k}`);
        // The architect gets the worktrees as CI left them, with the reason.
        if (gate.outcome === "failed") turn.found(gate.left, gate.beside);
        if (gate.outcome === "failed") return back(last, `The workflow refused completion. ${gate.reason}${restore}`, publicStep(run.id, gate.step, "Final CI failed"));
        const records = yield* step(`records-${k}`, { returns: S.String, retry: READ_RETRY },
          Effect.flatMap(milestonesOf(input.project, issue, id, settings.commands.identity), (all) => ownRecords(input.project, all.map((m) => m.url), run.id, settings.commands.identity)));
        yield* endIfClosed(`open-completion-${k}`);
        const review = yield* oneShot(run.id, `completion-${k}`, {
          ...session,
          ...sessionOf(settings, "architect"),
          reads: { repo: setup.worktree, commit: reached.heads[PLATFORM] },
          title: `${headline} · completion review`,
          timeout: REVIEW_TIMEOUT,
          quiet: QUIET,
          returns: completionReview(prdDiff),
          brief: fill(prompts.completion, {
            goal: input.goal,
            source: prd ? `Read the goal at the program start (\`${setup.bases[PLATFORM]}:PRD.md\`) and before retirement (\`${draft.prdSource}:PRD.md\`).` +
              (prdDiff ? `\n\n<goal-diff>\n${prdDiff}\n</goal-diff>` : " They match.") : "",
            branch,
            roadmap: ROADMAP,
            issue,
            repos: bullets(Object.entries(setup.places).map(([name, path]) => `${name}: ${path} at ${reached.heads[name]}`)),
            report: previous ?? "(none)",
            records,
            comments: [comments(), ...answers].join("\n"),
            note: draft.note,
            coverage: reached.coverage,
          }),
          leads: [goal, wordsOf(messages)],
        });
        if (review.outcome !== "done") return { stop: `Completion review failed: ${review.notice}` };
        if (review.value.gaps.length)
          return back(last, `The independent completion review found unfinished work. Plan these gaps.${restore}\n\n${bullets(review.value.gaps)}`,
            publicStep(run.id, `completion-${k}`, "Goal review found gaps"));
        heard = reconsider(yield* read(`heard-review-${k}`));
        if (heard) return heard;
        yield* endIfClosed(`open-done-${k}`);
        const note = [draft.note.trim(), reached.coverage, ...found.missing].join("\n\n");
        const delivery = yield* land(reached, note, k, shown, messages);
        return reconsider(delivery.pending) ?? { plan: { ...draft, pulls: delivery.pulls, note } };
      }),
      review: ({ n: k, draft, reviewed, earlier }) => ({
        revise: "the task and roadmap",
        name: `milestone-${k}`,
        session: { ...session, title: `${headline} · milestone ${n} review ${reviewed}` },
        reads: { repo: setup.worktree, commit: files.heads[PLATFORM] },
        brief: fill(prompts["plan-review"], {
          goal: input.goal,
          n,
          roadmap: ROADMAP,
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
        leads: [goal, wordsOf(messages)],
      }),
      // The architect's question; or its dispute with its reviewers, or `approvePlan`, where there is only one
      // repository. No epic puts a plan before the owner there, and the milestone's task is the plan its loop builds.
      ask: ({ n: k, limit, draft, open, found }) => Effect.gen(function* () {
        const task = taskOf(draft, found);
        const question = (open || setup.loop) && planQuestion({
          turn: k, limit, open, subject: `milestone ${n}`, found,
          approve: input.approvePlan,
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
        const said = Option.getOrNull(answer)?.reason?.trim();
        if (said) yield* keep(`owner-${what}-${k}`, (open
          ? `- the owner, asked by the architect "${open}"`
          : `- the owner, shown this plan of the milestone:\n<plan>\n${draft.title}\n\n${task}\n\n${execution(draft)}\n</plan>\n `) + `${{ stop: " ended the program", approve: " approved it" }[choice] ?? (open ? "" : " answered")}: ${said}`);
        if (choice === "stop") return { stop: open ? "the owner ended the program." : `the owner ended the program at the plan of milestone ${n}.` };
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
    if (!milestone.done && shown.size) yield* step("seen", { returns: S.Number }, acknowledge(input.project, messages));
    if (milestone.stop?.trim()) return yield* end(`the owner directed the program to stop: ${milestone.stop.trim()}\n\n${milestone.note}\n\n${where}`);
    return { ...milestone, heads };
  });
