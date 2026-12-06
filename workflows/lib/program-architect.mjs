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

// The milestone the architect plans, from the run's context `c`; the program ends (`end`) when the owner ends it or no
// session gives one.
export const architect = (c) =>
  Effect.gen(function* () {
    const { input, run, n, headline, branch, issue, setup, prompts, where, previous, end, asking } = c;
    // What the owner wrote on the program's issue since an architect last read it (`unread` of lib/github.mjs). It is
    // how the owner speaks to a program that does not stop for them. No later architect is given the comment again:
    // what of it binds the work ahead is in the roadmap, or in the record of the owner's decisions when it is one.
    const heard = issue ? yield* step.try("heard", { returns: Said }, unread(input.root, issue)) : null;
    // Added here and not named in the prompt: a run of an older definition reads the same prompt file.
    const ownerSaid =
      `\n\n## What the owner said on the program's issue\n\nTake each for what it is. Not all the owner says is a ` +
      `decision. A decision settles a choice or sets a rule, in so many words: record it where the root keeps the ` +
      `owner's decisions, in the commit of the roadmap, unless it is there already. An observation (a fault they saw), ` +
      `a hint or a wish is no decision and goes into no record of decisions: a fault is repaired, a hint weighs in your ` +
      `choices, a wish is planned or put on the roadmap, and none of it becomes a rule or a gate. Where it is not clear ` +
      `which one it is, take it as a wish and say in your \`note\` how you read it. No later architect reads these ` +
      `comments: what of them binds the work ahead goes into the roadmap.\n\n<said>\n` +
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
                    repos: Object.entries(setup.repos).map(([name, path]) => `- \`${name}\`: \`${path}\``).join("\n"),
                    quiet: QUIET,
                  }) + ownerSaid) + more,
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
      milestone = planned.value;
    }
    if (milestone === null) return yield* end(`no milestone after ${PLANS} sessions of the architect. ${where}`);
    // Marked only now: a comment read by a session that gave no result is read again by the next run.
    if (heard?.outcome === "done" && heard.value.length > 0)
      yield* step("seen", { returns: S.Number }, markRead(input.root, heard.value.map((c) => c.id)));
    return milestone;
  });
