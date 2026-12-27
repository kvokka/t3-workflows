// The schemas and keys of a program (program.mjs): the workflows it starts, its input, and what its setup, its
// architect and the run that builds a milestone return. Also the keys its milestones are found and settled by.
import { closed } from "../engine/input.mjs";
import { bullets } from "../engine/text.mjs";
import { Begun, buildOptions, EpicResult } from "../epic/schema.mjs";
import { LoopResult } from "../loop/schemas.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { childResult } from "../runs/results.mjs";
import { LOOP } from "../runs/runs.mjs";
import { draftResult } from "../sessions/findings.mjs";
import { programId } from "./bases.mjs";

const S = Schema;

export const tagOf = (id) => `program-${id}`; // every run of a program carries it
// The key of the run that builds a milestone (an epic, or a review loop of a single repository). It is <id>/m<n>,
// <id>/m<n>.<attempt> for a milestone planned again, and <id>/m<n>[.<attempt>]/qa<k> for a run that builds it again
// after QA.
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
const Before = S.Struct({ issue: S.String, rest: S.String });
// Only "all" may reach stack-e2e without arguments. An empty selection must never broaden a request.
export const E2ERun = S.Struct({ mode: S.Literals(["none", "all", "named"]), names: S.optional(S.Array(S.String)) })
  .check(S.makeFilter(({ mode, names }) => {
    if (mode !== "named") return names === undefined || "Omit names for all and none.";
    return (names?.length > 0 && names.every((name) => name.trim())) || "In named mode, supply at least one test name and omit blank names.";
  }));
const checks = {
  qa: S.optional(S.Array(S.Struct({ id: S.String, action: S.String })).check(S.makeFilter((list) =>
    (list.length > 0 && list.every(({ id, action }) => /^[a-z0-9_-]{1,32}$/.test(id) && action.trim()) &&
      new Set(list.map((x) => x.id)).size === list.length) || "List each required QA action with a unique short id, or omit qa."))),
  e2e: S.optional(S.Struct({ write: S.String, run: E2ERun })),
};
export const Deferred = S.Struct(checks).check(S.makeFilter(({ qa, e2e }) => !!(qa || e2e) || "Missing deferred checks."));
export const followUp = { before: S.optional(S.NullOr(Before)), deferred: S.optional(S.NullOr(Deferred)) };
// From a successful publication until GitHub accepts the closing record. Recovery resolves paths anew.
export const Closing = S.Struct({
  n: S.Number, ticket: S.String, mark: S.String, note: S.String,
  repos: S.Array(S.Struct({ repo: S.String, head: S.String, issue: S.NullOr(S.String) })),
});
export const closingOf = (branch) => T3.store.entry(`${branch}/closing`, Closing);
// What the owner answered in T3 on milestone `n`, for the run that plans it again. `keepAnswer` adds one, once however often its step runs.
export const answersOf = (branch, n) => T3.store.entry(`${branch}/answers/m${n}`, S.String);
export const keepAnswer = (branch, n, answer) => Effect.asVoid(answersOf(branch, n).update((held) => {
  const known = Option.getOrNull(held);
  return known?.includes(answer) ? known : [known, answer].filter(Boolean).join("\n");
}));

export const LoopIntent = S.Struct({ parent: S.String, project: S.String });
// The branch a milestone is built on, from the run that builds it. An epic names its own after its id. A review loop
// works on the one the program makes for it, named after its key, one per attempt, which a loop that builds the
// milestone again (`/qa<k>`) goes on with.
export const loopBranch = (key) => `milestone/${key.replace(/\/qa\d+$/, "").replace(/[/.]/g, "-")}`;
export const branchOf = (run) => (run.workflow === LOOP ? loopBranch(run.key) : `epic/${run.id.slice(0, 8)}`);

export const completionReview = (diff) => S.Struct({
  gaps: S.Array(S.String),
  ...(diff && { scope: S.optional(S.String) }),
}).check(S.makeFilter(({ gaps, scope }) => {
  if (gaps.some((gap) => !gap.trim())) return "Omit blank gaps.";
  return !diff || gaps.length > 0 || !!scope?.trim() || "Account for the PRD changes and cite the owner's authority for each withdrawn criterion in scope.";
}));

export const Payload = closed(S.Struct({
  project: S.String, // the main checkout of the platform repository, or of the product's only one, a T3 project
  goal: S.String, // what to build: the text, or the file of the repository that holds it (PRD.md)
  issue: S.optional(S.String), // the address of the program's issue: the program reports to it on GitHub
  thread: S.optional(S.String), // the starting thread, under which T3 keeps the milestone reports
  base: S.optional(S.String), // where the program's branches start in every repository; default: each checkout's HEAD
  autoMerge: S.optional(S.Boolean), // false: the owner looks at each milestone that passed and gives them something to see; default true
  milestones: S.optional(S.Number), // at most this many milestones from this run on; default 10
  ...buildOptions,
  program: S.optional(S.String), // the id of a program to go on with: its branches are program/<id>
  writers: S.optional(S.Array(S.String)), // set by a command, where `goal` is a text on GitHub: the people who wrote that
  // What a run gives the run of the next milestone: the first run since the last explicit start and the milestone's
  // number. Also how the milestone before ended, with what GitHub does not hold of it.
  chain: S.optional(S.Struct({ first: S.String, milestone: S.Number, report: S.String })),
})).check(S.makeFilter(({ program }) => program === undefined || programId.test(program) || "Invalid program id."));
// What of it is the owner's, for the run that goes on with the program.
export const ProgramInput = S.Struct({
  goal: S.String, base: S.optional(S.String), autoMerge: S.optional(S.Boolean), milestones: S.optional(S.Number), ...buildOptions,
});

// `places`: the folder each repository's milestones are built in, by its name.
// `loop`: a review loop builds each milestone when there is only one repository.
export const Setup = S.Struct({
  planning: S.Record(S.String, S.String),
  worktree: S.String, // of the platform
  heads: S.Record(S.String, S.String), // the commit in each of `places`, from which the architect goes on
  repos: S.Record(S.String, S.String),
  bases: S.Record(S.String, S.String),
  places: S.Record(S.String, S.String),
  loop: S.Boolean,
  left: S.NullOr(Begun),
});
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
  ...checks,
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
// when it left none. A loop builds the whole milestone in the only repository. `reader` is the run that asks.
export const builtOf = (run, reader, project) =>
  Effect.gen(function* () {
    const branch = branchOf(run);
    const left = yield* childResult({ runId: run.id, outcome: run.status }, reader, run.workflow === LOOP ? LoopResult : EpicResult, branch);
    if (left === null || run.workflow !== LOOP) return left;
    return {
      disposition: left.disposition,
      outcome: left.outcome,
      branch,
      repos: left.head === null ? [] : [{ repo: PLATFORM, path: project, worktree: left.worktree, head: left.head, issue: null, pull: null,
        ...(left.comparison && { comparison: left.comparison }) }],
      summary: left.summary,
      left: left.left, // the checkout as that loop left it
    };
  });
