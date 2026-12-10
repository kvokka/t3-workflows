// The schemas and keys of a program (program.mjs): the workflows it starts, its input, what its setup, its
// architect and the run that builds a milestone return, and the keys its milestones are found and settled by.
import { LoopResult, resultOf } from "./shell.mjs";

const S = Schema;

export const EPIC = "epic"; // the workflow that builds a milestone in a root of several repositories
export const PROGRAM = "program"; // this workflow, as the next run is started
// The workflow that builds a milestone in a root that is the only repository, and of the root's end-to-end tests.
export const LOOP = "review-loop";
const Model = S.Struct({
  instanceId: S.String,
  model: S.String,
  options: S.optional(S.Array(S.Struct({ id: S.String, value: S.Union([S.String, S.Boolean]) }))),
});
// The key of the run that builds a milestone (an epic, or a review loop of the root), and of the program run that
// plans it: <id>/m<n>, <id>/m<n>.<attempt> for a milestone planned again, and <id>/m<n>[.<attempt>]/qa<k> for a run
// that builds it again after QA.
export const MILESTONE_KEY = /\/m(\d+)(?:\.(\d+))?(?:\/qa(\d+))?$/;
export const attemptOf = (key) => {
  const [, n, attempt, qa] = MILESTONE_KEY.exec(key);
  return { n: Number(n), attempt: Number(attempt ?? 1), qa: Number(qa ?? 0) };
};
// Where a run stands among those of a program, by its key: its milestone, then its attempt, then its build after QA.
const order = (r) => {
  const { n, attempt, qa } = attemptOf(r.key);
  return (n * 1000 + attempt) * 100 + qa;
};
// `runs` (each with its `key`) from the latest milestone, attempt and build after QA to the first.
export const newestFirst = (runs) => [...runs].sort((a, b) => order(b) - order(a));
// A milestone that is merged or dropped is settled: the program goes on with the next one.
export const settledOf = (id, n) => T3.store.entry(`program/${id}/m${n}`, S.Literals(["merged", "dropped"]));
// The last settled milestone of a program whose build passed and whose stand failed or could not be checked: the next
// one that ends so goes to the owner, and its architect is told this one's outcome and what its stand showed, also by
// a run that goes on with the program.
export const Fell = S.Struct({ milestone: S.Number, outcome: S.String, seen: S.String });
export const fellOf = (id) => T3.store.entry(`program/${id}/fell`, Fell);

// The branch a milestone is built on, from the run that builds it: an epic names its own after its id; a review loop
// works on the one the program makes for it, named after its key, one per attempt, which a loop that builds the
// milestone again (`/qa<k>`) goes on with.
export const loopBranch = (key) => `milestone/${key.replace(/\/qa\d+$/, "").replace(/[/.]/g, "-")}`;
export const branchOf = (run) => (run.workflow === LOOP ? loopBranch(run.key) : `epic/${run.id.slice(0, 8)}`);

// A milestone whose epic built a part: its issue, and what it left for a later milestone.
export const Before = S.Struct({ issue: S.String, rest: S.String });
export const Payload = S.Struct({
  root: S.String, // the root checkout of the root repository, a T3 project; its epic.json names its other repositories
  goal: S.String, // what to build: the text, or the file of the root that holds it (PRD.md)
  thread: S.optional(S.String), // the thread that starts the program: it hears of every milestone
  issue: S.optional(S.String), // the address of the program's issue in the root repository: the program reports to it on GitHub
  autoMerge: S.optional(S.Boolean), // false: the owner looks at each milestone that passed and gives them something to see; default true
  milestones: S.optional(S.Number), // at most this many milestones from this run on; default 10
  base: S.optional(S.String), // where the program's branches start in every repository; default: each checkout's HEAD
  architect: S.optional(Model),
  // Input of each milestone's epic: rounds, its models, ...; of a review loop that builds one, `rounds`, `passScore`,
  // `planReviewers` and `approvePlan`.
  epic: S.optional(S.Record(S.String, S.Unknown)),
  qa: S.optional(Model), // the session that uses on its stand, as a user would, what the milestone built
  // What a run gives the run of the next milestone:
  program: S.optional(S.String), // the program's id: its branches are program/<id>
  milestone: S.optional(S.Number), // the number of this run's milestone
  report: S.optional(S.String), // how the milestone before ended
  before: S.optional(S.NullOr(Before)), // what its epic left out
});

// `places`: the folder each repository's milestones are built in, by its name of epic.json and `root` for the root.
// `loop`: only where the root is the only repository, and a review loop of it builds each milestone: what epic.json
// gives that loop (`ci`, `coder`, `reviewer` of `root`).
export const Setup = S.Struct({
  worktree: S.String,
  roadmap: S.String,
  repos: S.Record(S.String, S.String),
  places: S.Record(S.String, S.String),
  loop: S.optional(S.Record(S.String, S.Unknown)),
});
export const Milestone = S.Struct({
  done: S.Boolean, // the goal is reached: no further milestone
  title: S.String,
  task: S.String, // the task of the milestone, whole, for the run that builds it
  note: S.String, // for the owner: where the program stands
  review: S.optional(S.Boolean), // the owner can see or try something new after it; without it, they can
  qa: S.optional(S.Boolean), // QA uses what it built on its stand, as a user would; without it, no QA runs
  // The end-to-end tests the owner asked for, on its stand: what the root's loop writes first (empty: nothing), and
  // the names the root's `stack-e2e` runs, those written included (empty: none). Without it, none is written or run.
  e2e: S.optional(S.Struct({ write: S.String, run: S.Array(S.String) })),
  decisions: S.optional(S.Array(S.String)), // obligations the goal does not state, left out for the owner to take on
  question: S.optional(S.String),
  fresh: S.optional(S.Boolean), // the owner's direction to build a stopped milestone anew, without the work begun
  stop: S.optional(S.String), // the owner's direction to stop the program, in their words: nothing is built
  replies: S.optional(S.String), // what of the reviewers' findings it did not take, and why
});
export const Ran = S.Struct({ code: S.Number, tail: S.String });
// The result of a run of epic (EpicResult of epic.mjs).
export const EpicResult = S.Struct({
  disposition: S.String,
  outcome: S.String,
  branch: S.String,
  repos: S.Array(
    S.Struct({ repo: S.String, path: S.String, worktree: S.String, head: S.String, issue: S.NullOr(S.String), pull: S.NullOr(S.String) }),
  ),
  summary: S.NullOr(S.String),
  brief: S.optional(S.NullOr(S.Struct({ done: S.String, owner: S.Array(S.String) }))),
  rest: S.optional(S.NullOr(S.String)),
  issue: S.optional(S.NullOr(S.String)),
});
// What the run that built a milestone left (`run`: its `id`, `workflow` and `key`), as the result of an epic; null
// when it left none. A review loop built the whole milestone in the root, and one the owner accepted when its score
// stalled passed. One that ended before it had a place to work in (no `ci` script) built in no repository: its
// outcome says why.
export const builtOf = (run, root) =>
  Effect.map(resultOf(run.id, run.workflow === LOOP ? LoopResult : EpicResult).get, (found) => {
    const left = Option.getOrNull(found);
    if (left === null || run.workflow !== LOOP) return left;
    return {
      disposition: left.disposition === "accepted" ? "passed" : left.disposition,
      outcome: left.outcome,
      branch: left.branch ?? branchOf(run),
      repos: left.head === null ? [] : [{ repo: "root", path: root, worktree: left.worktree, head: left.head, issue: null, pull: null }],
      summary: left.summary,
    };
  });
