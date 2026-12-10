// The architect of a program (program.mjs): the session that reads the goal, the roadmap, how the milestone before
// ended and what the owner said on the program's issue, and plans the next milestone.
import { Said, markRead, unread } from "./github.mjs";
import { persist } from "./persist.mjs";
import { Milestone } from "./program-keys.mjs";
import { fill } from "./shell.mjs";

const { step, agent } = T3;
const S = Schema;

const ARCHITECT = { instanceId: "claude-coder", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
const SESSION_TIMEOUT = "1 hour";
const QUIET = "10 minutes";
const PLANS = 3; // sessions of the architect on one milestone: the first, and one per answer of the owner

// The milestone the architect plans, from the run's context `c`; the program ends (`end`) when the owner ends it, by
// an answer or by a direction on the program's issue (`stop` of the architect), or no session gives one.
export const architect = (c) =>
  Effect.gen(function* () {
    const { input, run, n, headline, branch, issue, setup, prompts, where, previous, again, end, asking } = c;
    // What the owner wrote on the program's issue since an architect last read it (`unread` of lib/github.mjs). It is
    // how the owner speaks to a program that does not stop for them. No later architect is given the comment again:
    // what of it binds the work ahead is in the roadmap, or in the record of the owner's decisions when it is one.
    const heard = issue ? yield* step.try("heard", { returns: Said }, unread(input.root, issue)) : null;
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
      `roadmap.\n\n<said>\n` +
      (heard === null
        ? "(the program has no issue on GitHub)"
        : heard.outcome === "done"
          ? heard.value.map((c) => `- ${c.by}, ${c.at}: ${c.body}`).join("\n") || "(nothing new: what they said before is in the roadmap and the root's record of the owner's decisions)"
          : `(the issue's comments could not be read: ${heard.reason})`) +
      `\n</said>`;

    // The milestone: one thread of the architect, which goes on for each answer of the owner.
    let milestone = null;
    let planner = null;
    let said = "";
    for (let k = 1; k <= PLANS && milestone === null; k++) {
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
                ? `The owner answered: ${said}\n\nGive your result again, whole.`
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
        said = Option.isSome(answer) ? answer.value.reason : "(left unanswered: decide it yourself and say what you chose)";
        continue;
      }
      // `approvePlan` of the epics' input, in a root that is the only repository: no epic puts a plan before the
      // owner there, and the milestone's task is the plan its loop builds.
      if (setup.loop && input.epic?.approvePlan && !planned.value.done && !planned.value.stop) {
        const answer = yield* asking(`owner-plan-${k}`, {
          title: `The plan of milestone ${n} · ${headline}`,
          kind: "owner",
          data: {
            question:
              `${planned.value.title}\n\n${planned.value.task}\n\n${where}` +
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
          said = answer.value.reason;
          continue;
        }
      }
      milestone = planned.value;
    }
    if (milestone === null) return yield* end(`no milestone after ${PLANS} sessions of the architect. ${where}`);
    // Marked only now: a comment read by a session that gave no result is read again by the next run.
    if (heard?.outcome === "done" && heard.value.length > 0)
      yield* step("seen", { returns: S.Number }, markRead(input.root, heard.value.map((c) => c.id)));
    if (milestone.stop) return yield* end(`the owner directed the program to stop: ${milestone.stop}\n\n${milestone.note}\n\n${where}`);
    return milestone;
  });
