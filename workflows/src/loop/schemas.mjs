// What a review loop runs on: its input, the results of its sessions and the place it works in.
import { Check } from "../ci/ci.mjs";
import { closed } from "../engine/input.mjs";
import { Comparison, Proposal } from "../evidence/comparison.mjs";
import { DESCRIPTION, validPair } from "../evidence/pair.mjs";
import { Tree } from "../git/tree.mjs";
import { limitFields } from "../runs/results.mjs";
import { Parent } from "../runs/runs.mjs";
import { Findings, validFindings } from "../sessions/findings.mjs";
import { Choices } from "../settings/run.mjs";
import { Answers, Gaps, Requests, Resolved, validDeclaration } from "./board.mjs";

const S = Schema;

export const Payload = closed(S.Struct({
  project: S.String, // the main checkout of a repository registered as a T3 project
  task: S.optional(S.String), // the task; with `continue`, a follow-up to it
  thread: S.optional(S.String), // the starting thread: its place is where the run works, and it holds the report
  worktree: S.optional(S.String), // the folder the run works in, instead of the place of `thread`
  base: S.optional(S.String), // the commit the work is reviewed from; default: HEAD at the start, or the base of `continue`
  continue: S.optional(S.String), // an ended run to go on from
  ci: S.optional(S.String), // a command for this run in place of the project's script
  issue: S.optional(S.String), // the issue of this work on GitHub: told when the run cannot go on by itself
  ...limitFields,
  roles: S.optional(Choices),
  // Set by the run that starts this one and waits for it. These are the branch it lends, the revision file of the
  // sessions, private notes on earlier work, follow-ups to a `continue`, and the part in an epic. `lender`: who made the
  // worktree, left out for one of a person. `head`: the accepted commit it stands at, left out where a loop before this one
  // says how it left the worktree.
  parent: S.optional(S.Struct({
    ...Parent.fields,
    branch: S.String,
    head: S.optional(S.String),
    lender: S.optional(S.String),
    refs: S.optional(S.String),
    begun: S.optional(S.String),
    followUps: S.optional(S.Array(S.Struct({ source: S.Literals(["owner", "epic"]), text: S.String }))),
    epic: S.optional(S.Struct({
      id: S.String, repo: S.String, working: S.Array(S.String), platform: S.String, gaps: Gaps,
    })),
  })),
}));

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
      if (value.status === "blocked" && value.checks?.length) return "blocked waits for the owner and runs no checks. Ask for them after the answer, or finish without the question";
      if (value.comparison && (value.status !== "done" || !validPair(value.comparison)))
        return `Only done can include a comparison. Give distinct full commit SHAs and a description of ${DESCRIPTION}.`;
      return epic ? validDeclaration(epic, shown, value) : true;
    }));

export const SummaryResult = S.Struct({ summary: S.String })
  .check(S.makeFilter(({ summary }) => !!summary.trim() || "Give the summary its text."));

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
export const locationFields = { base: S.String, branch: S.String, worktree: S.String, common: S.String };
export const locationIn = (setup) => Object.fromEntries(Object.keys(locationFields).map((name) => [name, setup[name]]));
// `at`: the worktree as the run takes it over.
export const Setup = S.Struct({ ...locationFields, project: S.String, creator: S.optional(S.String), at: Tree });

// What the loop leaves for the run that waits for it.
export const LoopResult = S.Struct({
  disposition: S.Literals(["passed", "stopped"]),
  outcome: S.String,
  worktree: S.NullOr(S.String),
  branch: S.NullOr(S.String),
  head: S.NullOr(S.String),
  left: S.optional(Tree), // the worktree as the run left it, which a person can have changed by the end
  comparison: S.optional(Comparison),
  score: S.NullOr(S.Number),
  summary: S.NullOr(S.String),
});
