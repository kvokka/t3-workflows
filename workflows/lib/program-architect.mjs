// The architect of a program (program.mjs): the session that reads the goal, the roadmap, how the milestone before
// ended and what the owner said on the program's issue, and plans the next milestone.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Said, markRead, unread } from "./github.mjs";
import { persist } from "./persist.mjs";
import { PLAN_REVIEWERS, PLAN_REVIEWS, UNREVIEWED, faultsOf, remarksOf, reviewOf } from "./plan-review.mjs";
import { Milestone } from "./program-keys.mjs";
import { fill } from "./shell.mjs";

const { step, agent } = T3;
const S = Schema;

const ARCHITECT = { instanceId: "claude-coder", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
const SESSION_TIMEOUT = "1 hour";
const QUIET = "10 minutes";
const PLANS = 3; // sessions of the architect on one milestone: the first, and one per answer of the owner
const LOOP_ROUNDS = 10; // the default rounds of review-loop, which the reviewers of a milestone are told of

// The milestone the architect plans, from the run's context `c`; the program ends (`end`) when the owner ends it, by
// an answer or by a direction on the program's issue (`stop` of the architect), or no session gives one.
export const architect = (c) =>
  Effect.gen(function* () {
    const { input, run, n, headline, branch, issue, setup, prompts, where, previous, again, end, asking } = c;
    // What the owner wrote on the program's issue since an architect last read it (`unread` of lib/github.mjs). It is
    // how the owner speaks to a program that does not stop for them. No later architect is given the comment again:
    // what of it binds the work ahead is in the roadmap, or in the record of the owner's decisions when it is one.
    const heard = issue ? yield* step.try("heard", { returns: Said }, unread(input.root, issue)) : null;
    // The comments as the architect and the reviewers of its task are given them.
    const comments =
      heard === null
        ? "(the program has no issue on GitHub)"
        : heard.outcome === "done"
          ? heard.value.map((c) => `- ${c.by}, ${c.at}: ${c.body}`).join("\n") || "(nothing new: what they said before is in the roadmap and the root's record of the owner's decisions)"
          : `(the issue's comments could not be read: ${heard.reason})`;
    // Added here and not named in the prompt: a run of an older definition reads the same prompt file.
    const ownerSaid =
      `\n\n## What the owner said on the program's issue\n\nTake each for what it is, and say in your \`note\` what ` +
      `you took it for. Not all the owner says is a decision. A decision says what holds when this program is over: it ` +
      `settles a choice of the product, sets a rule of the project or gives what only the owner can give (an access, a ` +
      `budget), in so many words. Record it where the root keeps the owner's decisions, in the commit of the roadmap, ` +
      `unless it is there already. A direction says what this program is to do: build this, this first, QA once more, ` +
      `the size of a milestone, how to report, go on without asking until a time, stop. Carry it out, and write it ` +
      `into no record of decisions: one this plan carries out whole is only answered in your \`note\`, and one that ` +
      `holds beyond this milestone goes to the roadmap's directions, with what ends it. A direction to stop the ` +
      `program you carry out by \`stop\` in your result: the owner's words that ask for it, with \`done\` false and ` +
      `\`title\` and \`task\` empty; the program ends there, and the owner starts it again when they choose. An "ok" ` +
      `to choices the agents listed is an acceptance: they stand as agents' choices, they wait for the owner no ` +
      `longer, and none becomes a decision. An observation (a fault they saw), a hint or a wish is none of these: a ` +
      `fault is repaired, a hint weighs in your choices, a wish is planned or put on the roadmap. None but a decision ` +
      `becomes a rule or a gate. Where it is not clear which one it is, take the lighter: a wish before a direction, ` +
      `a direction before a decision. What the report above gives as "The owner said" is the owner's word too, taken ` +
      `the same way. No later architect reads these comments: what of them binds the work ahead goes into the ` +
      `roadmap.\n\n<said>\n${comments}\n</said>`;

    // The milestone: one thread of the architect, which goes on for each answer of the owner.
    let milestone = null;
    let planner = null;
    let said = "";
    // Where a review loop builds the milestone with no epic between, the milestone's task is reviewed as an epic's
    // plan is (lib/plan-review.mjs), by `planReviewers` of the epics' input: nothing else reads it before it is built.
    const reviewers = setup.loop ? (input.epic?.planReviewers ?? PLAN_REVIEWERS) : [];
    // An epic's input is checked by the epic; here nothing else reads it, and one model in place of a list would run no review.
    if (!Array.isArray(reviewers)) return yield* end(`\`epic.planReviewers\` of the program's input is no list of models ([]: no review). ${where}`);
    let reviewed = 0; // the rounds of review the milestone had
    let earlier = "(none: this is the first review)"; // what the reviews before found, and the architect's replies
    let found = UNREVIEWED;
    const answers = []; // what the owner answered the architect in T3 on this milestone, for the reviewers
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
                  workspace: { type: "existing_worktree", worktreePath: setup.worktree, branch },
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
                    repos: Object.entries(setup.repos).map(([name, path]) => `- \`${name}\`: \`${path}\``).join("\n") || "(none but the root)",
                    quiet: QUIET,
                  }) +
                  // Who builds the milestone and what that asks of its task: after the prompt, as `ownerSaid` is.
                  `\n\n${prompts[setup.loop ? "by-loop" : "by-epic"] ?? ""}` +
                  ownerSaid) + more,
          }),
        { runId: run.id, who: "the architect of the milestone", cwd: input.root, issue, thread: input.thread, where },
      );
      if (planned === null) return yield* end(`the owner ended the program when the architect died. ${where}`);
      planner = planned.thread;
      if (planned.value.question) {
        const answer = yield* asking(`owner-milestone-${k}`, {
          title: `Question of the architect · ${headline}`,
          kind: "owner",
          data: { question: `${planned.value.question}\n\n${where}` },
          choices: [
            { value: "answer", description: "Your answer is the reason; the architect plans again with it.", requireReason: true },
            { value: "stop", description: "End the program here. Its branches keep the work." },
          ],
        });
        if (Option.isSome(answer) && answer.value.choice === "stop") return yield* end(`the owner ended the program. ${where}`);
        said = `The owner answered: ${Option.isSome(answer) ? answer.value.reason : "(left unanswered: decide it yourself and say what you chose)"}`;
        if (Option.isSome(answer)) answers.push(`- the owner, asked by the architect "${planned.value.question}": ${answer.value.reason}`);
        continue;
      }
      const draft = planned.value;
      if (reviewed < PLAN_REVIEWS && reviewers.length > 0 && !draft.done && !draft.stop) {
        reviewed++;
        if (draft.replies) earlier += `\n\nThe architect's replies:\n${draft.replies}`;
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
            workspace: { type: "existing_worktree", worktreePath: setup.worktree, branch },
            title: `${headline} · milestone ${n} review ${reviewed}`,
            quiet: QUIET,
          },
          timeout: SESSION_TIMEOUT,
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
            decisions: draft.decisions?.length ? draft.decisions.map((d) => `- ${d}`).join("\n") : "(none)",
            said: [comments, ...answers].join("\n"),
            note: draft.note.trim() || "(none)",
            rounds: input.epic?.rounds ?? LOOP_ROUNDS,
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
      const faults = faultsOf(found, draft.replies);
      // A fault that stands, or `approvePlan` of the epics' input, in a root that is the only repository: no epic puts a
      // plan before the owner there, and the milestone's task is the plan its loop builds.
      if (setup.loop && (faults || input.epic?.approvePlan) && !draft.done && !draft.stop) {
        const answer = yield* asking(`owner-plan-${k}`, {
          title: `${faults ? "A fault stands in the plan" : "The plan"} of milestone ${n} · ${headline}`,
          kind: "owner",
          data: {
            question:
              [faults, draft.title, task, ...found.missing, where].filter(Boolean).join("\n\n") +
              (again ? `\n\nThe milestone on GitHub, with how its attempt before ended: ${again.ticket}` : ""),
          },
          choices: [
            { value: "approve", description: "Build the milestone as planned." },
            { value: "answer", description: "Your answer is the reason; the architect plans again with it.", requireReason: true },
            { value: "stop", description: "End the program here. Its branches keep the work." },
          ],
        });
        // A question withdrawn unanswered: the plan stands approved, as an epic's does.
        const choice = Option.isSome(answer) ? answer.value.choice : "approve";
        if (choice === "stop") return yield* end(`the owner ended the program at the plan of milestone ${n}. ${where}`);
        if (choice === "answer") {
          // The owner has spoken on what stood: the next plan is not held to it again.
          if (faults) found = { ...found, findings: found.findings.filter((f) => f.weight !== "blocking") };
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
