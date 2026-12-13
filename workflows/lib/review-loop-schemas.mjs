// What review-loop.mjs runs on: the agents it starts and their time, its input, the results of its sessions
// and the place it works in.
import { Model } from "./sessions.mjs";
import { Waited, loopFields } from "./shell.mjs";
import { findingFields } from "./findings.mjs";
import { Answers, Requests, validDeclaration } from "./requests.mjs";
import { Check } from "./review-loop-ci.mjs";

const S = Schema;

export const CODER_TIMEOUT = "2 hours";
export const REVIEWER_TIMEOUT = "1 hour";
// How long a session may stay silent between turns (it waits for its background work) before it is asked for its result.
export const LOOP_QUIET = "30 minutes";

export const Payload = S.Struct({
  project: S.String, // the root checkout of a repository registered as a T3 project
  thread: S.optional(S.String), // the thread that starts the run: the run works in its place and reports to it
  worktree: S.optional(S.String), // the folder the run works in, instead of the place of `thread`
  // The wave gives the session its selection of rules and the loop a way to check all of them.
  epic: S.optional(S.Struct({ id: S.String, repo: S.String, rules: S.String, rulesRoot: S.String, rulesStamp: S.String })),
  waited: S.optional(Waited), // the run that waits for this one (`child` of lib/shell.mjs)
  issue: S.optional(S.String), // the issue of this work on GitHub: told when the run cannot go on by itself
  watcher: S.optional(S.String), // the thread that watches the run from above (an epic's): told likewise, instead of `thread`
  task: S.optional(S.String), // the task; with `continue`, the owner's follow-up to the task of that run
  continue: S.optional(S.String), // an ended run of review-loop to go on from
  ci: S.optional(S.String), // one-off command for a standalone run. Projects define the full gate in t3.json
  base: S.optional(S.String), // the commit the work is reviewed from; default: HEAD at the start, or the base of `continue`
  ...loopFields,
  summarizer: S.optional(Model),
});

const Observations = S.Array(S.Struct({
  kind: S.Literals(["offer", "confirm", "withdraw"]),
  evidence: S.String,
  id: S.optional(S.String), // a hint in this session's brief, for confirm and withdraw
  symptom: S.optional(S.String),
  action: S.optional(S.String),
  when: S.optional(S.String),
  files: S.optional(S.Array(S.String)),
  transient: S.optional(S.Boolean),
}));

const coderFields = {
  status: S.Literals(["done", "ci", "blocked"]),
  report: S.String,
  question: S.optional(S.String),
  observations: Observations,
  process: S.optional(S.Array(S.String)), // what the workflow failed to give the session
  checks: S.optional(S.Array(Check)), // runs for the workflow to make after the session, after the CI
};
export const coderResult = (epic, shown) =>
  S.Struct(epic ? { ...coderFields, requests: Requests, answers: S.optional(Answers) } : coderFields)
    .check(S.makeFilter((value) => {
      if (value.status === "blocked" && !value.question?.trim()) return "blocked requires a meaningful question";
      return epic ? validDeclaration(epic.repo, shown, value) : true;
    }));

const ReviewResult = S.Struct({
  score: S.Number,
  findings: S.Array(S.Struct(findingFields)),
  review: S.String, // what is no finding: the unverified, what waits for the owner, the next steps
  observations: Observations,
  process: S.optional(S.Array(S.String)), // what the workflow failed to give the session
  checks: S.optional(S.Array(Check)), // runs for the workflow to make after the next coder, after the CI
});

// T3 sends the filter's message to the reviewer while it still has the evidence in context.
export const reviewResult = (passScore) => ReviewResult.check(S.makeFilter(({ score, findings }) => {
  if (!Number.isFinite(score) || score < 0 || score > 10) return "score must be a number from 0 to 10";
  if (findings.some((f) => !f.text.trim())) return "findings must have text";
  if (score < passScore && !findings.some((f) => f.weight === "blocking"))
    return `Report the concrete blocking defect that justifies a score below ${passScore}, or correct the score if none exists. Desirable findings never block.`;
  return true;
}));

// `worktree` is the folder the run works in: the thread's worktree or the project's checkout.
export const locationFields = { base: S.String, branch: S.String, worktree: S.String, common: S.String };
export const Setup = S.Struct({ ...locationFields, project: S.String });
