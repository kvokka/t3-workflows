// What an epic runs with and gives back: the models of its sessions, its limits and budgets of time, its payload,
// epic.json, the results its sessions return, and the result it leaves for the run that waits for it.
import { draftResult } from "../sessions/findings.mjs";
import { Model } from "../settings/roles.mjs";
import { Comparison } from "../evidence/comparison.mjs";
import { loopFields } from "../runs/results.mjs";
import { Waited } from "../runs/runs.mjs";

const S = Schema;

export const SCOUT_TIMEOUT = "30 minutes";
export const PLANS = 4; // sessions of the architect on one plan: the first, and one per answer of the owner
export const RECONCILES = 3; // times the board of requests is settled in a row

export const epicOptions = {
  approvePlan: S.optional(S.Boolean), // ask the owner to approve the architect's plan; default false
  ...loopFields,
  architect: S.optional(Model),
  scout: S.optional(Model),
  seam: S.optional(Model), // a repository's own `coder` of epic.json goes first
  summarizer: S.optional(Model),
  planReviewers: S.optional(S.Array(Model)), // an empty list: the plan gets no review
  seamReviewer: S.optional(S.NullOr(Model)), // null: the seams get no review
};

export const planAnswersOf = (run) => T3.store.entry(`epic/${run}/answers`, S.String);
export const Begun = S.Struct({ common: S.String, repos: S.Record(S.String, S.String), planAnswers: S.optional(S.String) });
export const Payload = S.Struct({
  root: S.String, // the root checkout of the root repository, a T3 project with epic.json
  task: S.optional(S.String), // the feature and the state the owner wants; default: the title and body of `issue`
  begun: S.optional(Begun), // work found on resume, separate from the owner’s task
  milestonePlan: S.optional(S.String), // private execution details from the parent program
  plannedHeads: S.optional(S.Record(S.String, S.String)), // program tips or accepted tips from the build before QA
  issue: S.optional(S.String), // the address of the epic's issue in the root repository: the run reports to it on GitHub
  push: S.optional(S.Boolean), // with `issue`: push the branches and open the pull requests at the end; default true
  thread: S.optional(S.String), // the thread that starts the run and indexes the summary
  watcher: S.optional(S.String), // the parent thread under which T3 keeps question notices
  waited: S.optional(Waited), // the run that waits for this one (`child` of lib/runs.mjs)
  base: S.optional(S.String), // the branch or commit the epic starts from in every repository; default: each checkout's HEAD
  // The folders the run works in, by repository (`root` for the root), in place of worktrees of its own: the caller
  // keeps them (a program, from milestone to milestone) and gets them back on the epic's branch.
  worktrees: S.optional(S.Record(S.String, S.String)),
  ...epicOptions,
});

// epic.json, with absolute paths and the commit each repository starts from.
export const Config = S.Struct({
  repos: S.Record(
    S.String,
    S.Struct({
      path: S.String,
      base: S.String,
      about: S.String,
      coder: S.optional(Model),
    }),
  ),
});
export const Digest = S.Struct({ involved: S.Boolean, digest: S.String });
export const planResult = (found) => draftResult(found, {
  title: S.String,
  criteria: S.Array(S.String),
  repos: S.Array(S.Struct({ repo: S.String, task: S.String, done: S.String, rules: S.Array(S.String) })),
  seams: S.Array(S.Struct({ provider: S.String, consumers: S.Array(S.String), need: S.String, afterPrevious: S.Boolean })),
  root: S.String, // what it changed in the root repository; empty when nothing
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
          if (!remaining.delete(gap) || gaps.includes(gap) || !reason.trim())
            return `Seam ${seam}: explain each closed gap once using its original text and omit it from gaps.`;
        }
        for (const gap of remaining) {
          if (!gaps.includes(gap)) return `Seam ${seam}: repeat this gap unchanged or explain it in resolved: ${gap}`;
        }
      }
      return true;
    }));
};
export const Place = S.Struct({ path: S.String, base: S.String, created: S.Boolean });
// `done` and `owner` are what a program's issue shows of a milestone; `details` stays with the epic.
export const Summary = S.Struct({ done: S.String, owner: S.Array(S.String), details: S.String });
// What a run leaves for the run that waits for it (program.mjs). `passed`: every loop passed
// (`LoopResult` of lib/loop-result.mjs), and each requester has received its answer.
export const EpicResult = S.Struct({
  disposition: S.Literals(["passed", "failed", "stopped"]),
  outcome: S.String,
  branch: S.String,
  // `issue` is the repository's sub-issue (null when the epic's issue is its own) and `pull` its pull request, of a run
  // with `issue`.
  repos: S.Array(
    S.Struct({ repo: S.String, path: S.String, worktree: S.String, head: S.String, rootHead: S.optional(S.String),
      comparison: S.optional(Comparison), issue: S.NullOr(S.String), pull: S.NullOr(S.String) }),
  ),
  summary: S.NullOr(S.String),
  brief: S.optional(S.NullOr(S.Struct({ done: S.String, owner: S.Array(S.String) }))), // the summary's head, for a short report
  rest: S.optional(S.NullOr(S.String)), // what of the request the plan left for a later epic
  issue: S.optional(S.NullOr(S.String)), // the epic's own issue
});
