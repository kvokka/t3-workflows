// What review-loop.mjs runs on: the agents it starts by default and their time, its input, the results of its sessions
// and the place it works in.
import { Model } from "./sessions.mjs";
import { Waited } from "./shell.mjs";
import { findingFields } from "./findings.mjs";
import { Answers, Requests } from "./requests.mjs";
import { Check } from "./review-loop-ci.mjs";

const S = Schema;

export const CODER = { instanceId: "claude-coder", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
export const REVIEWER = { instanceId: "codex-coder", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "high" }] };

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
  ci: S.optional(S.String), // the full CI, `sh -c` where the run works; default: the script named `ci` of t3.json
  base: S.optional(S.String), // the commit the work is reviewed from; default: HEAD at the start, or the base of `continue`
  passScore: S.optional(S.Number), // default 9
  rounds: S.optional(S.Number), // default LOOP_ROUNDS
  coder: S.optional(Model),
  reviewer: S.optional(Model),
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

export const CoderResult = S.Struct({
  status: S.Literals(["done", "partial", "blocked"]),
  report: S.String,
  question: S.optional(S.String),
  observations: Observations,
  process: S.optional(S.Array(S.String)), // what the workflow failed to give the session
  checks: S.optional(S.Array(Check)), // runs for the workflow to make after the session, after the CI
  requests: S.optional(Requests), // in an epic: everything it still needs from the other repositories
  answers: S.optional(Answers), // in an epic: its answers to their requests
});
export const ReviewResult = S.Struct({
  score: S.Number,
  findings: S.Array(S.Struct(findingFields)),
  review: S.String, // what is no finding: the unverified, what waits for the owner, the next steps
  observations: Observations,
  process: S.optional(S.Array(S.String)), // what the workflow failed to give the session
  checks: S.optional(S.Array(Check)), // runs for the workflow to make after the next coder, after the CI
});
// `worktree` is the folder the run works in: the thread's worktree or the project's checkout.
export const Setup = S.Struct({ base: S.String, branch: S.String, worktree: S.String });
