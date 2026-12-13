// The schemas and keys of a program (program.mjs): the workflows it starts, its input, what its setup, its
// architect and the run that builds a milestone return, and the keys its milestones are found and settled by.
import { Model } from "./sessions.mjs";
import { Begun, EpicResult, epicOptions } from "./epic-schema.mjs";
import { draftResult } from "./findings.mjs";
import { programId } from "./program-bases.mjs";
import { LOOP, LoopResult, bullets, childResult } from "./shell.mjs";

const S = Schema;

export const EPIC = "epic"; // the workflow that builds a milestone in a root of several repositories
export const PROGRAM = "program"; // this workflow, as the next run is started
export const tagOf = (id) => `program-${id}`; // every run of a program carries it
// The key of the run that builds a milestone (an epic, or a review loop of the root):
// <id>/m<n>, <id>/m<n>.<attempt> for a milestone planned again, and <id>/m<n>[.<attempt>]/qa<k> for a run
// that builds it again after QA.
export const MILESTONE_KEY = /\/m(\d+)(?:\.(\d+))?(?:\/qa(\d+))?$/;
export const attemptOf = (key) => {
  const [, n, attempt, qa] = MILESTONE_KEY.exec(key);
  return { n: Number(n), attempt: Number(attempt ?? 1), qa: Number(qa ?? 0) };
};
// `runs` (each with its `key`) from the latest milestone, then attempt, then build after QA, to the first.
export const newestFirst = (runs) =>
  [...runs].sort((x, y) => {
    const [a, b] = [attemptOf(x.key), attemptOf(y.key)];
    return b.n - a.n || b.attempt - a.attempt || b.qa - a.qa;
  });
// A milestone whose epic built a part: its issue, and what it left for a later milestone.
export const Before = S.Struct({ issue: S.String, rest: S.String });
// A milestone that is merged or dropped is settled; the store says so of a program that is not on GitHub
// (`settledAt` of lib/program-told.mjs reads either): the program goes on with the next one. `fell`: its build passed and
// its stand failed or could not be checked; the next one that ends so too goes to the owner. `report` and `before` are
// what the next milestone gets of it, from the run that settled it and from one that goes on with the program alike.
const Settled = S.Struct({ fell: S.Boolean, report: S.String, before: S.NullOr(Before) });
export const settledOf = (id, n) => T3.store.entry(`program/${id}/m${n}`, Settled);

// From a successful publication until GitHub accepts the closing record. Recovery resolves paths anew.
export const Closing = S.Struct({
  n: S.Number, ticket: S.String, mark: S.String, note: S.String,
  repos: S.Array(S.Struct({ repo: S.String, head: S.String, issue: S.NullOr(S.String) })),
});
export const closingOf = (branch) => T3.store.entry(`${branch}/closing`, Closing);

export const LoopIntent = S.Struct({ parent: S.String, root: S.String });
// The branch a milestone is built on, from the run that builds it: an epic names its own after its id; a review loop
// works on the one the program makes for it, named after its key, one per attempt, which a loop that builds the
// milestone again (`/qa<k>`) goes on with.
export const loopBranch = (key) => `milestone/${key.replace(/\/qa\d+$/, "").replace(/[/.]/g, "-")}`;
export const branchOf = (run) => (run.workflow === LOOP ? loopBranch(run.key) : `epic/${run.id.slice(0, 8)}`);

export const completionReview = (diff) => S.Struct({
  gaps: S.Array(S.String),
  ...(diff && { scope: S.optional(S.String) }),
}).check(S.makeFilter(({ gaps, scope }) =>
  !diff || gaps.length > 0 || !!scope?.trim() || "Account for the PRD changes and cite the owner's authority for each withdrawn criterion in scope."));

export const Payload = S.Struct({
  root: S.String, // the root checkout of the root repository, a T3 project; its epic.json names its other repositories
  goal: S.String, // what to build: the text, or the file of the root that holds it (PRD.md)
  thread: S.optional(S.String), // the starting thread indexes all milestone reports in T3
  issue: S.optional(S.String), // the address of the program's issue in the root repository: the program reports to it on GitHub
  autoMerge: S.optional(S.Boolean), // false: the owner looks at each milestone that passed and gives them something to see; default true
  milestones: S.optional(S.Number), // at most this many milestones from this run on; default 10
  base: S.optional(S.String), // where the program's branches start in every repository; default: each checkout's HEAD
  architect: S.optional(Model),
  // A loop building a milestone takes the loop limits, planReviewers and approvePlan here.
  epic: S.optional(S.Struct(epicOptions)),
  qa: S.optional(Model), // the session that uses on its stand, as a user would, what the milestone built
  // What a run gives the run of the next milestone:
  program: S.optional(S.String), // the program's id: its branches are program/<id>
  chain: S.optional(S.String), // full id of the first run since the last explicit start
  milestone: S.optional(S.Number), // the number of this run's milestone
  report: S.optional(S.String), // how the milestone before ended
  before: S.optional(S.NullOr(Before)), // what its epic left out
}).check(S.makeFilter(({ program }) => program === undefined || programId.test(program) || "Invalid program id."));

// `places`: the folder each repository's milestones are built in, by its name of epic.json and `root` for the root.
// `loop`: a review loop builds each milestone when the root is the only repository.
export const Setup = S.Struct({
  planning: S.Record(S.String, S.String),
  worktree: S.String,
  roadmap: S.String,
  repos: S.Record(S.String, S.String),
  bases: S.Record(S.String, S.String),
  places: S.Record(S.String, S.String),
  loop: S.Boolean,
  left: S.NullOr(Begun),
});
// Only "all" may reach stack-e2e without arguments. An empty selection must never broaden a request.
export const E2ERun = S.Struct({ mode: S.Literals(["none", "all", "named"]), names: S.optional(S.Array(S.String)) })
  .check(S.makeFilter(({ mode, names }) => {
    if (mode !== "named") return names === undefined || "Omit names for all and none.";
    return (names?.length > 0 && names.every((name) => name.trim())) || "In named mode, supply at least one test name and omit blank names.";
  }));
export const testsToRun = ({ mode, names }) =>
  mode === "named" ? names.map((name) => `\`${name}\``).join(", ") : mode === "all" ? "all tests" : "no tests";

export const scenarios = (qa) => qa?.map(({ id, action }) => `- ${id}: ${action}`).join("\n") ?? "(none)";

export const ownerPreview = ({ autoMerge }, { review }) => autoMerge === false && review !== false;

// Only planning sessions and the private part of a plan approval receive these details.
export const milestonePlan = (input, draft) => {
  const { fresh = false, review = true, qa, e2e, decisions } = draft;
  return [
    "## How the program will run this milestone",
    `On a normal pass (\`review=${review}\`, \`autoMerge=${input.autoMerge ?? true}\`) ` +
      (ownerPreview(input, draft) ? "ask the owner before merging into the program." : "merge automatically into the program."),
    `With \`fresh=${fresh}\` ` + (fresh ? "withhold the handoff from unfinished attempts." : "pass on any unfinished work."),
    `QA scenarios\n${scenarios(qa)}`,
    `E2E to write\n${e2e?.write.trim() || "(none)"}\n\nE2E (\`${e2e?.run.mode ?? "none"}\`) to run: ${e2e ? testsToRun(e2e.run) : "no tests"}`,
    decisions?.length && `Left for the owner to decide\n${bullets(decisions)}`,
  ].filter(Boolean).join("\n\n");
};

export const milestoneResult = (prd, found) => draftResult(found, {
  done: S.Boolean, // the goal is reached: no further milestone
  title: S.optional(S.String),
  task: S.optional(S.String), // the task of the milestone, whole, for the run that builds it
  // For the owner: the answer to what they said, what the milestone is and why now, what a later one needs of them.
  note: S.String,
  coverage: S.optional(S.Array(S.Struct({ criterion: S.String, repo: S.String, file: S.String, line: S.Number }))),
  ...(prd && { prdSource: S.optional(S.String) }), // the parent of the commit retiring this goal's PRD.md
  review: S.optional(S.Boolean), // the owner can see or try something new after it; without it, they can
  qa: S.optional(S.Array(S.Struct({ id: S.String, action: S.String })).check(S.makeFilter((list) =>
    (list.length > 0 && list.every(({ id, action }) => /^[a-z0-9_-]{1,32}$/.test(id) && action.trim()) &&
      new Set(list.map((x) => x.id)).size === list.length) || "List each required QA action with a unique short id, or omit qa."))),
  // Without an owner request, omit e2e. An empty write still allows a run of existing tests.
  e2e: S.optional(S.Struct({ write: S.String, run: E2ERun })),
  decisions: S.optional(S.Array(S.String)), // obligations the goal does not state, left out for the owner to take on
  question: S.optional(S.String),
  fresh: S.optional(S.Boolean), // the owner's direction to build a stopped milestone anew, without the work begun
  stop: S.optional(S.String), // the owner's direction to stop the program, in their words: nothing is built
}, ({ done, title, task, question, stop, note, coverage, prdSource, review, qa, e2e, fresh, decisions }) => {
  const states = [done, question?.trim(), stop?.trim()].filter(Boolean);
  if (states.length > 1) return "Choose one of question, stop or completion.";
  if (!done && (coverage !== undefined || prdSource !== undefined)) return "Only completion carries coverage or prdSource.";
  if (states.length) {
    if (title?.trim() || task?.trim() || [review, qa, e2e, fresh, decisions].some((field) => field !== undefined))
      return "Only a work plan carries a title, task or build instructions.";
    if (done && (!note.trim() || !coverage?.length)) return "Completion needs a final note and coverage.";
    return true;
  }
  if (!title?.trim() || Array.from(title).length > 70) return "The title must have 1 to 70 characters.";
  return !!task?.trim() || "Give the milestone a non-empty task.";
});
// How a stack script ended. `said` is for the run's page: T3 shows the first value of a result in the row of its step.
export const Ran = S.Struct({
  said: S.String, code: S.Number, timedOut: S.Boolean, tail: S.String, addresses: S.optional(S.String),
});
// What the run that built a milestone left (`run`: its `id`, `workflow` and `key`), as the result of an epic; null
// when it left none. A loop builds the whole milestone in the root.
export const builtOf = (run, root) =>
  Effect.gen(function* () {
    const branch = branchOf(run);
    const left = yield* childResult({ runId: run.id, outcome: run.status }, run.workflow === LOOP ? LoopResult : EpicResult, branch);
    if (left === null || run.workflow !== LOOP) return left;
    return {
      disposition: left.disposition,
      outcome: left.outcome,
      branch,
      repos: left.head === null ? [] : [{ repo: "root", path: root, worktree: left.worktree, head: left.head, issue: null, pull: null,
        ...(left.comparison && { comparison: left.comparison }) }],
      summary: left.summary,
    };
  });
