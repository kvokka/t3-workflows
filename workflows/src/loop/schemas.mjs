// What review-loop.mjs runs on: the agents it starts and their time, its input, the results of its sessions
// and the place it works in.
import { Model } from "../settings/roles.mjs";
import { DESCRIPTION, Proposal, validPair } from "../evidence/comparison.mjs";
import { loopFields } from "../runs/results.mjs";
import { Waited } from "../runs/runs.mjs";
import { Findings, validFindings } from "../sessions/findings.mjs";
import { Answers, Gaps, Requests, Resolved, validDeclaration } from "./board.mjs";
import { Check } from "../ci/ci.mjs";

const S = Schema;

export const CODER_TIMEOUT = "2 hours";
export const REVIEWER_TIMEOUT = "1 hour";
// How long a session may stay silent between turns (it waits for its background work) before it is asked for its result.
export const LOOP_QUIET = "30 minutes";

const shared = S.optional(S.Struct({ root: S.String, head: S.String }));
export const Payload = S.Struct({
  project: S.String, // the root checkout of a repository registered as a T3 project
  thread: S.optional(S.String), // the starting thread identifies the workspace and the report
  worktree: S.optional(S.String), // the folder the run works in, instead of the place of `thread`
  branch: S.optional(S.String), // the branch a program lends to a build or a stand repair
  shared, // the main checkout and pinned commit from standalone member preflight
  // The wave gives the session its selection of rules and the loop a way to check all of them.
  epic: S.optional(S.Struct({
    head: S.optional(S.String), // accepted plan or seam commit, until a loop has saved its own checkpoint
    id: S.String, repo: S.String, working: S.Array(S.String), rules: S.String, rulesRoot: S.String,
    rootHead: S.String, rulesStamp: S.String, gaps: Gaps,
  })),
  waited: S.optional(Waited), // the run that waits for this one (`child` of lib/runs.mjs)
  issue: S.optional(S.String), // the issue of this work on GitHub: told when the run cannot go on by itself
  watcher: S.optional(S.String), // the parent thread under which T3 keeps question notices
  task: S.optional(S.String), // a task, a standalone follow-up or the program's stand report
  begun: S.optional(S.String), // private handoff from a restarted epic or program
  followUps: S.optional(S.Array(S.Struct({ source: S.Literals(["owner", "epic"]), text: S.String }))),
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
  comparison: S.optional(Proposal),
  report: S.String,
  question: S.optional(S.String),
  observations: Observations,
  process: S.optional(S.Array(S.String)), // what the workflow failed to give the session
  checks: S.optional(S.Array(Check)), // runs for the workflow to make after the session, after the CI
};
export const coderResult = (epic, shown) =>
  S.Struct({
    ...coderFields,
    ...(epic && { requests: Requests }),
    ...(epic && shown.some((q) => q.to === epic.repo) && { answers: S.optional(Answers) }),
    ...(epic?.gaps?.length && { resolved: S.optional(Resolved) }),
  })
    .check(S.makeFilter((value) => {
      if (value.status === "blocked" && !value.question?.trim()) return "blocked requires a meaningful question";
      if (value.comparison && (value.status !== "done" || !validPair(value.comparison)))
        return `Only done can include a comparison. Give distinct full commit SHAs and a description of ${DESCRIPTION}.`;
      return epic ? validDeclaration(epic, shown, value) : true;
    }));

export const ReviewResult = S.Struct({
  publishComparison: S.optional(S.Boolean),
  score: S.Number,
  findings: Findings,
  review: S.String, // what is no finding: the unverified, what waits for the owner, the next steps
  observations: Observations,
  process: S.optional(S.Array(S.String)), // what the workflow failed to give the session
}).check(S.makeFilter(({ score, findings }) => {
  if (!Number.isFinite(score) || score < 0 || score > 10) return "score must be a number from 0 to 10";
  return validFindings({ findings });
}));

// `worktree` is the folder the run works in: the thread's worktree or the project's checkout.
export const locationFields = { base: S.String, branch: S.String, worktree: S.String, common: S.String, shared };
export const Setup = S.Struct({ ...locationFields, project: S.String });
