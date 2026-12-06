// What an epic runs with and gives back: the models of its sessions, its limits and budgets of time, its payload,
// epic.json, the results its sessions return, and the result it leaves for the run that waits for it.
import { Parent } from "./shell.mjs";

const S = Schema;

export const LOOP = "review-loop"; // the workflow of a repository's part
const Model = S.Struct({
  instanceId: S.String,
  model: S.String,
  options: S.optional(S.Array(S.Struct({ id: S.String, value: S.Union([S.String, S.Boolean]) }))),
});
export const ARCHITECT = { instanceId: "claude-coder", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
export const SCOUT = { instanceId: "claude-coder", model: "claude-sonnet-5-5", options: [{ id: "effort", value: "high" }] };
export const SEAM = { instanceId: "claude-coder", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
export const QA = { instanceId: "claude-coder", model: "claude-sonnet-5-5", options: [{ id: "effort", value: "high" }] };
export const SUMMARIZER = { instanceId: "codex-coder", model: "gpt-6.1-terra", options: [{ id: "reasoningEffort", value: "high" }] };
// Each draft of a plan is read by every one of them, in parallel, on two harnesses.
export const PLAN_REVIEWERS = [
  { instanceId: "claude-coder", model: "claude-fable-5-2", options: [{ id: "effort", value: "high" }] },
  { instanceId: "codex-coder", model: "gpt-6.2-astra", options: [{ id: "reasoningEffort", value: "high" }] },
];
export const SEAM_REVIEWER = { instanceId: "codex-coder", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "high" }] };

export const SESSION_TIMEOUT = "1 hour";
export const SCOUT_TIMEOUT = "30 minutes";
export const REVIEW_TIMEOUT = "30 minutes"; // a review of a plan or a seam reads and writes nothing
// How long a session may stay silent between turns (it waits for its background work) before it is asked for its result.
export const QUIET = "10 minutes";
// What the stack scripts keep of the server's environment.
export const STACK_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR", "DOCKER_HOST", "XDG_RUNTIME_DIR"];
export const PLANS = 4; // sessions of the architect on one plan: the first, and one per answer of the owner
export const PLAN_REVIEWS = 2; // rounds of review a plan gets at most, each but a passing one followed by a session of the architect
export const LOOP_ROUNDS = 10; // the default rounds of review-loop, which the architect sizes the tasks by
export const RECONCILES = 3; // times the board of requests is settled in a row
export const STARTS = 2; // starts of the stack that may fail without taking a run of QA
export const FOLLOW_ROUNDS = 4; // the rounds of a loop started again for a request, an answer or a defect

export const Payload = S.Struct({
  root: S.String, // the root checkout of the root repository, a T3 project with epic.json
  task: S.optional(S.String), // the feature and the state the owner wants; default: the title and body of `issue`
  issue: S.optional(S.String), // the address of the epic's issue in the root repository: the run reports to it on GitHub
  push: S.optional(S.Boolean), // with `issue`: push the branches and open the pull requests at the end; default true
  thread: S.optional(S.String), // the thread that starts the run: it gets the summary
  watcher: S.optional(S.String), // the thread that watches the run from above (a program's): told when it cannot go on
  base: S.optional(S.String), // the branch or commit the epic starts from in every repository; default: each checkout's HEAD
  // The folders the run works in, by repository (`root` for the root), in place of worktrees of its own: the caller
  // keeps them (a program, from milestone to milestone) and gets them back on the epic's branch.
  worktrees: S.optional(S.Record(S.String, S.String)),
  approvePlan: S.optional(S.Boolean), // ask the owner to approve the architect's plan; default false
  rounds: S.optional(S.Number), // the rounds of a repository's loop; default: the loop's own
  passScore: S.optional(S.Number), // the pass score of a repository's loop; default: the loop's own
  cycles: S.optional(S.Number), // runs of QA; one that did not pass goes to a triage, and each but the last to its fixes; default 2
  architect: S.optional(Model),
  scout: S.optional(Model),
  seam: S.optional(Model), // a repository's own `coder` of epic.json goes first
  qa: S.optional(Model),
  summarizer: S.optional(Model),
  planReviewers: S.optional(S.Array(Model)), // an empty list: the plan gets no review
  seamReviewer: S.optional(S.NullOr(Model)), // null: the seams get no review
  parent: S.optional(Parent), // the run that waits for the end of this one
});

// epic.json, with the paths made absolute.
export const Config = S.Struct({
  repos: S.Record(
    S.String,
    S.Struct({
      path: S.String,
      about: S.String,
      coder: S.optional(Model),
      reviewer: S.optional(Model),
      ci: S.optional(S.String),
    }),
  ),
});
// The scripts `stack-up` and `stack-down` of the root's t3.json.
export const Stack = S.Struct({ up: S.NullOr(S.String), down: S.NullOr(S.String) });
export const Digest = S.Struct({ involved: S.Boolean, digest: S.String });
export const Plan = S.Struct({
  title: S.String,
  criteria: S.Array(S.String),
  repos: S.Array(S.Struct({ repo: S.String, task: S.String, done: S.String, rules: S.Array(S.String) })),
  seams: S.Array(S.Struct({ provider: S.String, consumers: S.Array(S.String), need: S.String })),
  root: S.String, // what it changed in the root repository; empty when nothing
  rest: S.optional(S.String), // what of the request this epic does not build, for a later one; empty when it builds all
  question: S.optional(S.String),
  decisions: S.optional(S.Array(S.String)), // obligations the request does not state, left out of the plan for the owner
  replies: S.optional(S.String), // what of the reviewers' findings it did not take, and why
});
export const PlanReview = S.Struct({ verdict: S.Literals(["pass", "revise"]), findings: S.String });
export const SeamReview = S.Struct({ fixes: S.Array(S.Struct({ repo: S.String, fix: S.String })), note: S.String });
export const Side = S.Struct({ summary: S.String, files: S.Array(S.String), gaps: S.Array(S.String) });
export const Place = S.Struct({ path: S.String, base: S.String });
export const Ran = S.Struct({ code: S.Number, tail: S.String });
export const Verdict = S.Struct({
  verdict: S.Literals(["pass", "fail"]),
  criteria: S.Array(
    S.Struct({ criterion: S.String, state: S.Literals(["pass", "fail", "unverified"]), evidence: S.String }),
  ),
  report: S.String,
});
// `done` and `owner` are what a program's issue shows of a milestone; `details` stays with the epic.
export const Summary = S.Struct({ done: S.String, owner: S.Array(S.String), details: S.String });
export const Triage = S.Struct({
  waves: S.Array(S.Array(S.Struct({ repo: S.String, task: S.String }))),
  note: S.String,
});
// What a run leaves for the run that waits for it (program.mjs). `passed`: QA passed, or the loops passed and the root
// has no stack to run QA on.
export const EpicResult = S.Struct({
  disposition: S.Literals(["passed", "failed", "stopped"]),
  outcome: S.String,
  branch: S.String,
  // `issue` is the repository's sub-issue (null when the epic's issue is its own) and `pull` its pull request, of a run
  // with `issue`.
  repos: S.Array(
    S.Struct({ repo: S.String, path: S.String, worktree: S.String, head: S.String, issue: S.NullOr(S.String), pull: S.NullOr(S.String) }),
  ),
  summary: S.NullOr(S.String),
  brief: S.optional(S.NullOr(S.Struct({ done: S.String, owner: S.Array(S.String) }))), // the summary's head, for a short report
  rest: S.optional(S.NullOr(S.String)), // what of the request the plan left for a later epic
  issue: S.optional(S.NullOr(S.String)), // the epic's own issue
  // How to bring up the epic's stand again, from its worktrees: the owner tries the work on it (program.mjs).
  stand: S.optional(S.NullOr(S.Struct({ cwd: S.String, env: S.Record(S.String, S.String), up: S.String, down: S.NullOr(S.String) }))),
});
