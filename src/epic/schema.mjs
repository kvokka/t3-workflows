// What an epic runs with and gives back: its limits, its input, its repositories, the results its sessions return, and the
// result it leaves for the run that waits for it.
import { closed } from "../engine/input.mjs";
import { Comparison } from "../evidence/comparison.mjs";
import { limitFields } from "../runs/results.mjs";
import { answersAt } from "../runs/answers.mjs";
import { Parent } from "../runs/runs.mjs";
import { draftResult } from "../sessions/findings.mjs";
import { Choice, Choices } from "../settings/run.mjs";

const S = Schema;

export const PLANS = 4; // sessions of the architect on one plan: the first, and one per answer of the owner
export const RECONCILES = 3; // times the board of requests is settled in a row

// How the work is planned and built, for an epic and for each milestone of a program.
export const buildOptions = {
  approvePlan: S.optional(S.Boolean), // ask the owner to approve the plan; default false
  ...limitFields,
  roles: S.optional(Choices), // clients, models and efforts in place of the settings' own
  planReviewers: S.optional(S.Array(Choice)), // several reviewers of the plan at once; an empty list: no review
  seamReview: S.optional(S.Boolean), // false: the seams get no review
};

// What the owner answered this epic in T3, for the one that goes on after it.
export const planAnswersOf = (run) => answersAt(`epic/${run}/answers`);
export const Begun = S.Struct({ common: S.String, repos: S.Record(S.String, S.String), planAnswers: S.optional(S.String) });
// Two of these as one, the older one first; null without any.
export const joined = (one, other) => !one || !other ? one || other || null : {
  common: [one.common, other.common].filter(Boolean).join("\n\n"),
  repos: Object.fromEntries(Object.keys({ ...one.repos, ...other.repos }).map((repo) => [repo, [one.repos[repo], other.repos[repo]].filter(Boolean).join("\n\n")])),
  ...((one.planAnswers || other.planAnswers) && { planAnswers: [one.planAnswers, other.planAnswers].filter(Boolean).join("\n") }),
};
export const Payload = closed(S.Struct({
  project: S.String, // the main checkout of the platform repository, a T3 project with engineering/platform.toml
  task: S.optional(S.String), // the feature and the state the owner wants; default: the text of `issue`
  issue: S.optional(S.String), // the address of the epic's issue in the platform repository: the run reports to it
  push: S.optional(S.Boolean), // with `issue`: push the branches and open the pull requests at the end; default true
  thread: S.optional(S.String), // the starting thread, under which T3 keeps the reports
  base: S.optional(S.String), // the branch or commit to start from in every repository; default: each checkout's HEAD
  // The folders the run works in, by repository, in place of worktrees of its own: the caller keeps them and gets them
  // back on the epic's branch.
  worktrees: S.optional(S.Record(S.String, S.String)),
  begun: S.optional(Begun), // earlier work to go on with, apart from the owner's task
  writers: S.optional(S.Array(S.String)), // set by a command, where `task` is a text on GitHub: the people who wrote that
  given: S.optional(S.NullOr(Begun)), // set by a command: the part of `begun` that a person gave an epic before
  ...buildOptions,
  // Set by the program that starts this epic and waits for it: who made the `worktrees`, how it will run the milestone, and
  // the commits it planned on.
  parent: S.optional(S.Struct({ ...Parent.fields, lender: S.String, plan: S.String, heads: S.Record(S.String, S.String) })),
}));

// What of an epic's input is the owner's, for the epic that goes on from it.
export const EpicInput = S.Struct({ task: S.optional(S.String), base: S.optional(S.String), push: S.optional(S.Boolean), ...buildOptions });

// The repositories by their names, each with its checkout and the commit the epic starts it from.
export const Config = S.Struct({
  repos: S.Record(S.String, S.Struct({ path: S.String, base: S.String, repository: S.optional(S.String) })),
});
export const Digest = S.Struct({ involved: S.Boolean, digest: S.String });
export const planResult = (found) => draftResult(found, {
  title: S.String,
  criteria: S.Array(S.String),
  repos: S.Array(S.Struct({ repo: S.String, task: S.String, done: S.String })),
  seams: S.Array(S.Struct({ provider: S.String, consumers: S.Array(S.String), need: S.String, afterPrevious: S.Boolean })),
  shared: S.String, // what it changed in the platform repository for all of them; empty when nothing
  rest: S.optional(S.String), // what of the request this epic does not build, for a later one; empty when it builds all
  question: S.optional(S.String),
  decisions: S.optional(S.Array(S.String)), // obligations the request does not state, left out of the plan for the owner
});
export const seamReview = (sides) =>
  S.Struct({ fixes: S.Array(S.Struct({ repo: S.String, fix: S.String })), note: S.String })
    .check(S.makeFilter(({ fixes }) => fixes.every((f) => sides.includes(f.repo) && f.fix.trim()) ||
      "Give each fix a side of this seam and a non-empty description."));

export const hasOpenGaps = (previous) => [...previous.values()].some((gaps) => gaps?.length);
export const sideResult = (previous, serves) => {
  const open = hasOpenGaps(previous);
  const contract = S.Struct({
    seam: S.Number, summary: S.String, files: S.Array(S.String), checks: S.Array(S.String),
    ...(!serves && { gaps: S.Array(S.String) }),
    ...(open && { resolved: S.optional(S.Array(S.Struct({ gap: S.String, reason: S.String }))) }),
  });
  return S.Struct({ contracts: S.Array(contract) })
    .check(S.makeFilter(({ contracts }) => {
      const numbers = [...previous.keys()];
      if (contracts.length !== numbers.length || numbers.some((n) => contracts.filter((c) => c.seam === n).length !== 1))
        return `Return exactly one contract per seam number (${numbers.join(", ")}).`;
      for (const { seam, summary, files, checks, gaps, resolved } of contracts) {
        if (serves && (gaps !== undefined || resolved !== undefined)) return "Only consumers report gaps.";
        if (!open && resolved !== undefined) return "Only a client with open gaps reports resolutions.";
        if (!summary.trim() || [...files, ...checks, ...(gaps ?? [])].some((line) => !line.trim()))
          return "Give each seam a summary and omit blank entries.";
        if (!open) continue;
        const remaining = new Set(previous.get(seam));
        for (const { gap, reason } of resolved ?? []) {
          if (gaps.includes(gap)) return `Seam ${seam}: this gap is in both gaps and resolved, keep one: ${gap}`;
          if (!reason.trim()) return `Seam ${seam}: give the reason in resolved for this gap: ${gap}`;
          if (!remaining.delete(gap)) {
            return `Seam ${seam}: resolved has a text that is none of the open gaps, or has it twice: ${gap}\n` +
              `Copy the text of a gap exactly, or leave the entry out. Still open are:\n${[...remaining].map((g) => `- ${g}`).join("\n") || "(none)"}`;
          }
        }
        for (const gap of remaining) {
          if (!gaps.includes(gap)) return `Seam ${seam}: repeat this gap unchanged or explain it in resolved: ${gap}`;
        }
      }
      return true;
    }));
};
// `creator`: who made it, left out for a folder that a person lent.
export const Place = S.Struct({ path: S.String, base: S.String, created: S.Boolean, creator: S.optional(S.String) });
// The worktree of `repo` in the run's context, as each check of it takes it (`onBranch`).
export const treeOf = ({ repos, places, branch }, repo) => ({ project: repos[repo].path, worktree: places[repo].path, branch, creator: places[repo].creator });
// `done` and `owner` are what a program's issue shows of a milestone; `details` stays with the epic.
export const Summary = S.Struct({ done: S.String, owner: S.Array(S.String), details: S.String });
// What a run leaves for the program that waits for it. `passed`: every loop passed, and each requester has received its
// answer.
export const EpicResult = S.Struct({
  disposition: S.Literals(["passed", "failed", "stopped"]),
  outcome: S.String,
  branch: S.String,
  // `issue` is the repository's sub-issue (null when the epic's issue is its own) and `pull` its pull request, of a run
  // with `issue`.
  repos: S.Array(
    S.Struct({ repo: S.String, path: S.String, worktree: S.String, head: S.String,
      comparison: S.optional(Comparison), issue: S.NullOr(S.String), pull: S.NullOr(S.String) }),
  ),
  summary: S.NullOr(S.String),
  brief: S.optional(S.NullOr(S.Struct({ done: S.String, owner: S.Array(S.String) }))), // the summary's head, for a short report
  rest: S.optional(S.NullOr(S.String)), // what of the request the plan left for a later epic
  issue: S.optional(S.NullOr(S.String)), // the epic's own issue
});
