// program: a goal too large for one epic (an MVP, a PRD), built milestone by milestone.
//
//   architect picks the next milestone -> epic -> merge into the program's branches -> the next run, and again
//
// - Nothing is planned whole in advance. A run is one milestone: the architect reads the goal, the roadmap and how the
//   milestone before ended, brings the roadmap up to date and details only the next milestone, sized to one epic: a
//   part that works end to end and that QA can walk. The first one is the skeleton: every repository running
//   together on the thinnest path through the system.
// - The roadmap is a file of the root repository (`roadmap` of epic.json, default docs/roadmap.md), committed by the
//   architect: the memory between milestones is git, and every architect is a new session that reads it.
// - The milestone is built by a run of `epic` (epic.mjs), which starts from the program's branch `program/<id>` in
//   every repository. A milestone that is merged moves those branches forward to it; `main` is never touched, and the
//   owner merges the program's branches when they choose.
// - Every repository has one worktree of the program, and each milestone's epic builds in it on its own branch: the
//   milestones follow one another, so one folder per repository holds their builds, and a milestone starts on the
//   build cache of the one before.
// - A milestone is no release: what an earlier one wrote binds no later one. An obligation the goal does not state is
//   the owner's to take on: the architect leaves it out and names it (`decisions`), the run puts it before the owner
//   with the architect's `note` and goes on, and what the owner writes on the program's issue reaches the architect
//   of the next milestone, which marks it with 👀 and answers in its `note`.
// - The owner is not asked to look at work midway. A milestone that passed is merged unasked, unless the owner asked
//   to see the milestones (`autoMerge: false`) and this one gives them something to see or try (`review` of the
//   architect). A milestone that did not pass always goes to the owner: merge it as it is, drop it, or stop. While
//   they decide, the milestone's stand is up for them to try, with what QA saw and where the work is.
// - The run then starts the run of the next milestone and ends: one run per milestone keeps each journal short.
// - A run given `program` without `milestone` (the owner going on after the limit of milestones, a stop, a cancel or a
//   restart of the T3 server) goes on where the program stands (`resumeOf`): after the last milestone that was merged
//   or dropped, or with the one that was not, planned again under its number and on its issue. A run that cannot go
//   on (T3 restarted without its version) is ended there, and what its end leaves undone is done and told.
// - A cancelled run leaves no work behind it: its epic is cancelled, a stand it brought up is stopped, and its issue
//   says so (`onEnd`).
// - The program shows on GitHub (lib/github.mjs), on `issue`, the program's issue in the root repository, or on one it
//   opens there itself when given none (`ownIssue`). A milestone is a sub-issue of it, and its epic hangs the
//   repositories' issues under the milestone. That epic opens no pull request, since its work lands in the program's
//   branches: a milestone that is merged or dropped is a comment on the program's issue, and a merged one pushes the
//   branches, keeps a pull request per repository from `program/<id>` (a draft until the goal is reached) and closes
//   its issues; each pull request names with "Closes" the issues of its repository that the merged milestones
//   closed, so GitHub links them. A question to the owner names the issue, the pull requests and the milestone's diff on GitHub.
// - The program's issue is the owner's page: per milestone it gets what the architect says and asks, then what was
//   done and what the owner owes, each in a few lines; the plan, the summary and what QA found stay on the
//   milestone's issue. It is "In progress" until the architect holds the goal reached, whatever its sub-issues
//   show: a milestone may be cut (`rest` of its epic), and the next one is opened only when it is planned. Nothing
//   closes it but the owner, or their merge of the one pull request of a program that opened the issue itself.
// - A session that dies twice (lib/persist.mjs) is told on the program's issue and to `thread`; the epic of a
//   milestone gets `thread` as its `watcher`, and passes it on to its loops.
//
// The prompt is in program/, read at the start of each run; epic/README.md describes the whole design.
//
//   t3 workflow start program --key <unique> --input '{"root":"/abs/root","thread":"<id>","goal":"PRD.md"}'
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Issue,
  Said,
  abandon,
  close,
  comment,
  doneUnder,
  foundIssue,
  gh,
  madeBy,
  markRead,
  marker,
  ofRepo,
  ownIssue,
  pullRequest,
  push,
  question,
  readIssue,
  sign,
  subIssue,
  subIssues,
  unread,
} from "./lib/github.mjs";
import { child, persist } from "./lib/persist.mjs";
import { STACK_TIMEOUT_MS, exec, fill, git, onStand, readPrompts, resultOf, scriptsOf, standOf, startRun } from "./lib/shell.mjs";

const { workflow, step, agent, ask, stop, title, subject } = T3;
const S = Schema;

const EPIC = "epic"; // the workflow of a milestone
const PROGRAM = "program"; // this workflow, as the next run is started
const LOOP = "review-loop"; // the workflow of an epic's repository
const Model = S.Struct({
  instanceId: S.String,
  model: S.String,
  options: S.optional(S.Array(S.Struct({ id: S.String, value: S.Union([S.String, S.Boolean]) }))),
});
const ARCHITECT = { instanceId: "claude-coder", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
const SESSION_TIMEOUT = "1 hour";
const QUIET = "10 minutes";
const PLANS = 3; // sessions of the architect on one milestone: the first, and one per answer of the owner
// The key of a milestone's epic, and of the program run that plans it: <id>/m<n>, and <id>/m<n>.<attempt> for the
// epic of a milestone planned again.
const MILESTONE_KEY = /\/m(\d+)(?:\.(\d+))?$/;
export const attemptOf = (key) => {
  const [, n, attempt] = MILESTONE_KEY.exec(key);
  return { n: Number(n), attempt: Number(attempt ?? 1) };
};
// The run of the latest milestone and attempt among `runs` (each with its `key`), null for none.
export const latestOf = (runs) => {
  const order = (r) => attemptOf(r.key).n * 1000 + attemptOf(r.key).attempt;
  return runs.reduce((a, b) => (a && order(a) >= order(b) ? a : b), null);
};
// A milestone that is merged or dropped is settled: the program goes on with the next one.
const settledOf = (id, n) => T3.store.entry(`program/${id}/m${n}`, S.Literals(["merged", "dropped"]));

// A milestone whose epic built a part: its issue, and what it left for a later milestone.
const Before = S.Struct({ issue: S.String, rest: S.String });
const Payload = S.Struct({
  root: S.String, // the root checkout of the root repository, a T3 project with epic.json
  goal: S.String, // what to build: the text, or the file of the root that holds it (PRD.md)
  thread: S.optional(S.String), // the thread that starts the program: it hears of every milestone
  issue: S.optional(S.String), // the address of the program's issue in the root repository: the program reports to it on GitHub
  autoMerge: S.optional(S.Boolean), // false: the owner looks at each milestone that passed and gives them something to see; default true
  milestones: S.optional(S.Number), // at most this many milestones from this run on; default 10
  base: S.optional(S.String), // where the program's branches start in every repository; default: each checkout's HEAD
  architect: S.optional(Model),
  epic: S.optional(S.Record(S.String, S.Unknown)), // input of each milestone's epic: rounds, cycles, its models, ...
  // What a run gives the run of the next milestone:
  program: S.optional(S.String), // the program's id: its branches are program/<id>
  milestone: S.optional(S.Number), // the number of this run's milestone
  report: S.optional(S.String), // how the milestone before ended
  before: S.optional(S.NullOr(Before)), // what its epic left out
});

// `places`: the folder each repository's milestones are built in, by its name of epic.json and `root` for the root.
const Setup = S.Struct({ worktree: S.String, roadmap: S.String, repos: S.Record(S.String, S.String), places: S.Record(S.String, S.String) });
const Milestone = S.Struct({
  done: S.Boolean, // the goal is reached: no further milestone
  title: S.String,
  task: S.String, // the task of the milestone's epic, whole
  note: S.String, // for the owner: where the program stands
  review: S.optional(S.Boolean), // the owner can see or try something new after it; without it, they can
  decisions: S.optional(S.Array(S.String)), // obligations the goal does not state, left out for the owner to take on
  question: S.optional(S.String),
});
const Ran = S.Struct({ code: S.Number, tail: S.String });
// The result of a run of epic (EpicResult of epic.mjs).
const EpicResult = S.Struct({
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
  stand: S.optional(S.NullOr(S.Struct({ cwd: S.String, env: S.Record(S.String, S.String), up: S.String, down: S.NullOr(S.String) }))),
});

// A kept folder back on the program's branch. What a milestone left there uncommitted is that milestone's: it goes to
// a stash named after its branch, not into the next one.
const home = (path, branch) =>
  Effect.gen(function* () {
    const on = yield* git(path, "rev-parse", "--abbrev-ref", "HEAD");
    if (on === branch) return;
    if ((yield* git(path, "status", "--porcelain")) !== "") yield* git(path, "stash", "push", "--include-untracked", "--message", `left on ${on}`);
    yield* git(path, "switch", branch);
  });

// The program's branch in the root and in every repository of epic.json, and a worktree of it in each: the root's is
// where the architect keeps the roadmap, and every milestone's epic builds in them, on its own branch, so one folder
// per repository holds the builds of the whole program. All of it is made once and found again by the runs after.
const setupOf = (root, branch, base) =>
  Effect.gen(function* () {
    const config = JSON.parse(
      yield* Effect.tryPromise({
        try: () => readFile(join(root, "epic.json"), "utf8"),
        catch: (cause) => new Error(`${root} has no readable epic.json (${cause.message})`),
      }),
    );
    const repos = Object.fromEntries(Object.entries(config.repos ?? {}).map(([name, repo]) => [name, resolve(root, repo.path)]));
    for (const path of [root, ...Object.values(repos)])
      if ((yield* exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], path)).code !== 0)
        yield* git(path, "branch", branch, yield* git(path, "rev-parse", "--verify", `${base ?? "HEAD"}^{commit}`));
    // shortcut: the worktrees go under ~/.t3/worktrees, T3's default; read T3's own folder once T3CODE_HOME is set here.
    const places = {};
    // epic.json may name the root itself: one folder for both names.
    for (const [name, path] of Object.entries({ ...repos, root })) {
      const place = join(homedir(), ".t3", "worktrees", basename(path), branch.replace("/", "-"));
      places[name] = place;
      if (!`${yield* git(path, "worktree", "list", "--porcelain")}\n`.includes(`worktree ${place}\n`)) {
        yield* git(path, "worktree", "add", place, branch);
        // What T3 runs in a worktree it makes itself: the epics find the folder made and run none.
        for (const script of (yield* scriptsOf(place)).filter((s) => s.runOnWorktreeCreate)) {
          const ran = yield* exec("sh", ["-c", script.command], place, STACK_TIMEOUT_MS);
          if (ran.code !== 0) return yield* Effect.fail(new Error(`${script.name} in ${place} exited ${ran.code}: ${ran.out.slice(-2000)}`));
        }
      }
      yield* home(place, branch);
    }
    return { worktree: places.root, roadmap: config.roadmap ?? "docs/roadmap.md", repos, places };
  });

// The runs of T3 as the CLI lists them: only it says a run's version, and which runs T3 no longer has the version of
// (`retired`).
const listed = Effect.flatMap(exec("t3", ["workflow", "list", "--json"], homedir()), (r) =>
  r.code === 0 ? Effect.succeed(JSON.parse(r.stdout)) : Effect.fail(new Error(`t3 workflow list: ${r.out.trim()}`)),
);
const milestoneEpics = (id) => Effect.map(T3.runs({ workflow: EPIC, keyPrefix: `${id}/m` }), (runs) => runs.filter((r) => MILESTONE_KEY.test(r.key)));
// Every run of a program carries its tag. A run of an older version is found by its id or key, or, when it went on
// under the owner's key, by the epic of the program its title names while it waits.
const tagOf = (id) => `program-${id}`;
const programRuns = (id) =>
  Effect.gen(function* () {
    const tagged = yield* T3.runs({ workflow: PROGRAM, tag: tagOf(id) });
    const epics = yield* milestoneEpics(id);
    const older = (yield* T3.runs({ workflow: PROGRAM })).filter(
      (r) =>
        !tagged.some((t) => t.id === r.id) &&
        (r.id.startsWith(id) || r.key.startsWith(`${id}/`) || epics.some((e) => r.title.includes(`epic ${e.id}`))),
    );
    return [...tagged, ...older];
  });
// The epic a run of the program started, for its `onEnd`: a cancel ends that one and no other.
const epicOf = (runId) => T3.store.entry(`program-epics/${runId}`, S.String);

// What a run that goes on with a program ends first: a run of the program or of its epic that T3 has no version of
// any more never goes on, so it is cancelled with the run that waits for it, and what its `onEnd` would do (T3 runs
// none without the version) is done here: its loops cancelled, its stand stopped. What it ended, and why, for the
// owner. Refused while any other run of the program is under way.
const endStuck = (id, self) =>
  Effect.gen(function* () {
    const busy = [...(yield* programRuns(id)), ...(yield* milestoneEpics(id))].filter((r) => r.id !== self && r.endedAt === null);
    if (busy.length === 0) return [];
    const all = yield* listed;
    const of = (r) => all.find((l) => l.runId === r.id) ?? {};
    const retired = busy.filter((r) => of(r).retired);
    // One milestone's epic runs at a time, and its program's run waits for it: one of them retired stops both. A
    // program's run retired while its epic still works is waited for: the epic's end may be good work.
    // shortcut: an epic that ends after its program's run was retired is planned again; take its result over (the
    // owner's merge question) once that happens.
    if (!retired.some((r) => r.workflow === EPIC) && retired.length < busy.length)
      return yield* Effect.fail(
        new Error(
          `the program ${id} is still under way: ` +
            busy
              .map((r) => `${r.workflow} ${r.id} (${r.status}${of(r).retired ? ", which T3 cannot go on with" : r.status === "paused" ? `: resume it, \`t3 workflow resume ${r.id}\`` : ""})`)
              .join(", "),
        ),
      );
    const why = (r) =>
      of(r).retired
        ? `the T3 server restarted without ${r.workflow}@${of(r).version}, the version the run started on, so it cannot go on ` +
          `(it was ${r.status}${of(r).detail ? `: ${of(r).detail}` : ""})`
        : `it waited for ${retired.map((x) => `${x.workflow} ${x.id}`).join(", ")}, which cannot go on`;
    const ended = [];
    // The epic first: a program's run cancelled first would cancel it with its own reason.
    for (const r of [...busy.filter((r) => r.workflow === EPIC), ...busy.filter((r) => r.workflow !== EPIC)]) {
      const reason = why(r);
      yield* T3.cancel(r.id, `the run ${self} goes on with the program: ${reason}`);
      let line = `${r.workflow} ${r.id}: ${reason}`;
      if (of(r).retired) {
        if (r.workflow === EPIC)
          for (const loop of yield* T3.runs({ workflow: LOOP, keyPrefix: `${r.id}/` }))
            if (loop.endedAt === null) yield* T3.cancel(loop.id, `its epic ${r.id} cannot go on: ${reason}`);
        const stand = Option.getOrNull(yield* standOf(r.id).get);
        if (stand?.down) {
          const down = yield* onStand(stand, stand.down);
          if (down.code === 0) yield* standOf(r.id).delete;
          line += down.code === 0 ? "; its stand is stopped" : `; its stand did not stop (\`${stand.down}\` exited ${down.code}: ${down.out.slice(-500)})`;
        }
      }
      ended.push(line);
    }
    return ended;
  });

// Where a program stands, for a run that goes on with it. A milestone that is settled is followed by the next one. One
// that is not (its epic stopped, failed or was cancelled) is planned again under its number and on its issue, by an
// epic of the key `<id>/m<n>.<attempt>`; `again` names what the attempt before left on GitHub, for the run to close.
const Resume = S.Struct({
  milestone: S.Number,
  attempt: S.Number,
  report: S.NullOr(S.String),
  before: S.optional(S.NullOr(Before)),
  again: S.NullOr(S.Struct({ ticket: S.String, epic: S.String, how: S.String })),
});
const resumeOf = (id, branch, root, issue, ended) =>
  Effect.gen(function* () {
    const epics = yield* milestoneEpics(id);
    if (epics.length === 0) return { milestone: 1, attempt: 1, report: null, again: null };
    const last = latestOf(epics);
    const { n, attempt } = attemptOf(last.key);
    const found = yield* resultOf(last.id, EpicResult).get;
    const epic = Option.isSome(found) ? found.value : null;
    // A program run of an older version kept no record of a milestone settled: its epic's work in the program's
    // branch is taken for a merge. The epics of those runs are of version 16 or older.
    let settled = Option.getOrNull(yield* settledOf(id, n).get);
    if (settled === null && epic?.repos.length && ((yield* listed).find((l) => l.runId === last.id)?.version ?? 0) <= 16) {
      let merged = true;
      for (const { path, head } of epic.repos) merged &&= (yield* exec("git", ["merge-base", "--is-ancestor", head, branch], path)).code === 0;
      if (merged) settled = "merged";
    }
    if (settled && epic)
      return {
        milestone: n + 1,
        attempt: 1,
        report:
          `Milestone ${n}: ${epic.disposition}: ${epic.outcome}. ` +
          (settled === "merged" ? `It is merged into ${branch}.` : `The owner dropped it: ${branch} is without its work, which stays on ${epic.branch}.`) +
          (epic.issue ? ` Its issue: ${epic.issue}` : "") +
          (settled === "merged" ? leftOut(epic.rest) : "") +
          `\n\n${epic.summary ?? ""}`,
        before: settled === "merged" && epic.issue && epic.rest ? { issue: epic.issue, rest: epic.rest } : null,
        again: null,
      };
    const how = epic
      ? `its epic ${last.id} ended ${epic.disposition}: ${epic.outcome}. It is not merged: its work stays on ${epic.branch}`
      : `its epic ${last.id} ended ${last.status}${last.detail ? ` (${last.detail})` : ""} with no result. Nothing of it is merged`;
    const ticket = epic?.issue ?? (issue ? ((yield* foundIssue(root, marker("program", id, `m${n}`)))?.url ?? null) : null);
    // The milestone before this one, as its own attempt was told of it.
    const prior = latestOf(epics.filter((r) => attemptOf(r.key).n === n - 1));
    const told = prior ? Option.getOrNull(yield* resultOf(prior.id, EpicResult).get) : null;
    return {
      milestone: n,
      attempt: attempt + 1,
      report:
        `Milestone ${n} did not end, and this run plans it again, under its number` +
        (ticket ? ` and on its issue ${ticket}` : "") +
        `: ${how}.` +
        (ended.length ? `\nThis run ended what could not go on:\n${ended.map((e) => `- ${e}`).join("\n")}` : "") +
        `\nPlan it from where the program stands: the same, smaller, or another way, as what it met calls for.` +
        (epic ? `\n\n${epic.summary ?? ""}` : ""),
      before: told?.issue && told.rest && Option.getOrNull(yield* settledOf(id, n - 1).get) !== "dropped" ? { issue: told.issue, rest: told.rest } : null,
      again: ticket ? { ticket, epic: last.id, how } : null,
    };
  });

// What the architect of the next milestone is told of a milestone whose epic built a part.
const leftOut = (rest) => (rest ? `\nIts epic built a part of it and left out, for a later milestone: ${rest}` : "");
// The line a program is named by: the first heading of the file its goal names, else the goal's first line.
const headlineOf = (root, goal) =>
  Effect.promise(async () => {
    const text = goal.trim().includes("\n") ? null : await readFile(join(root, goal.trim()), "utf8").catch(() => null);
    return (/^#\s+(.+)$/m.exec(text ?? "")?.[1] ?? goal.trim().split("\n")[0]).trim().slice(0, 60);
  });
// The changes of the commit `head` of `to` over `from` on GitHub, once `to` is pushed; null when it has none. The
// commit and not the branch: it is what a merge takes.
const compare = (path, from, to, head) =>
  Effect.gen(function* () {
    if (!(yield* push(path, to, from))) return null;
    return `${yield* gh(path, "repo", "view", "--json", "url", "--jq", ".url")}/compare/${from}...${head}`;
  });

// A milestone joins the program's branch, which only ever moves forward: the epic started from it. What joins is the
// commit the epic ended on, not its branch, which may have moved since the owner was shown it.
const mergeOf = (setup, branch, epic) =>
  Effect.gen(function* () {
    for (const { repo, head } of epic.repos) {
      yield* home(setup.places[repo], branch);
      yield* git(setup.places[repo], "merge", "--ff-only", head);
    }
    return epic.repos.length;
  });
// A milestone left out: its folders go back to the program's branch, and its own branch keeps its work.
const homeAll = (setup, branch) =>
  Effect.gen(function* () {
    for (const place of new Set(Object.values(setup.places))) yield* home(place, branch);
    return Object.keys(setup.places).length;
  });

export default workflow(
  "program",
  {
    version: 17,
    payload: Payload,
    asks: { owner: "Question of a program" },
    // A cancelled run cleans up after itself: the milestone's epic is a run of its own, which T3 does not cancel with
    // the program; the stand it brought up for the owner goes down; and the program's issue says what happened and how
    // to go on. The epic tells its own issue.
    onEnd: (input, end) =>
      Effect.gen(function* () {
        if (end.outcome !== "cancelled") return;
        const id = input.program ?? end.id.slice(0, 8);
        // Only the epic this run started: an `onEnd` that runs again later must not end the epic of a run that went on.
        const epic = Option.getOrNull(yield* epicOf(end.id).get);
        if (epic) yield* T3.cancel(epic, `the program run ${end.id} was cancelled`);
        // The stand once: an `onEnd` that runs again finds it gone, and leaves the stand of a later run alone.
        const stand = Option.getOrNull(yield* standOf(end.id).get);
        const down = stand?.down ? yield* onStand(stand, stand.down) : null;
        if (stand) yield* standOf(end.id).delete;
        const issue = input.issue ?? (yield* foundIssue(input.root, marker("program", id)))?.url;
        if (issue)
          yield* comment(
            input.root,
            issue,
            marker("program", id, "cancelled", end.id),
            `## The program's run \`${end.id}\` was cancelled\n\n${end.reason ?? "No reason was given."}\n\n` +
              (epic ? `Its milestone's epic ${epic} is cancelled with it; its issue says what it leaves. ` : "") +
              (down ? (down.code === 0 ? "The stand it brought up is stopped. " : `The stand it brought up did not stop (\`${stand.down}\` exited ${down.code}):\n\n${down.out.slice(-2000)}\n\n`) : "") +
              `Nothing is merged that was not merged before. A new run given \`"program": "${id}"\` goes on: it plans the milestone that did not end again, on its issue.`,
          );
      }),
  },
  (input, run) =>
    Effect.gen(function* () {
      const id = input.program ?? run.id.slice(0, 8);
      const left = input.milestones ?? 10;
      const branch = `program/${id}`;
      const headline = yield* step("headline", { returns: S.String }, headlineOf(input.root, input.goal));
      if (input.thread) yield* subject({ threadId: input.thread });
      yield* T3.tags([tagOf(id)]);
      // A program given no issue opens its own; one that cannot be opened (a root not on GitHub) holds nothing back.
      const read = yield* step.try(
        "issue",
        { returns: Issue },
        input.issue
          ? readIssue(input.root, input.issue)
          : ownIssue(
              input.root,
              marker("program", id),
              headline,
              `The goal: ${input.goal}\n\nBuilt milestone by milestone by the T3 workflow \`program\` on the branch \`${branch}\` of the root and of every repository. Each milestone is a sub-issue and a comment here; the pull requests from \`${branch}\` stay drafts until the goal is reached, and merging them is the owner's.`,
            ),
      );
      const issue = read.outcome === "done" ? read.value.url : null;
      // An issue the program opened itself carries its marker: it is named as the program is and typed as an epic,
      // also one opened under another name. An issue the owner gave keeps its title and type.
      const own = issue !== null && read.value.body.includes(marker("program", id));
      const named = own ? headline : (read.value?.title ?? headline);
      if (own) {
        if (read.value.title !== headline) yield* step.try("gh-title", { returns: S.String }, gh(input.root, "issue", "edit", issue, "--title", headline));
        yield* step.try("gh-type", { returns: S.String }, sign(input.root, issue, { type: "Epic" }));
      }
      const going = input.program && input.milestone === undefined;
      // What going on ends is a step of its own: what it ended stays told when a later step fails.
      const stuck = going ? yield* step.try("resume-ended", { returns: S.Array(S.String) }, endStuck(id, run.id)) : null;
      const resumed =
        stuck?.outcome === "failed"
          ? stuck
          : going
            ? yield* step.try("resume", { returns: Resume }, resumeOf(id, branch, input.root, issue, stuck.value))
            : null;
      const ended = stuck?.outcome === "done" ? stuck.value : [];
      if (resumed?.outcome === "failed") {
        // What it ended before it failed is told with the failure: no later run finds it.
        const reason = resumed.reason + (ended.length ? `\n\nThe run ended first:\n${ended.map((e) => `- ${e}`).join("\n")}` : "");
        if (issue)
          yield* step.try(
            "gh-refused",
            { returns: S.String },
            comment(input.root, issue, marker("program", id, "refused", run.id), `## The program cannot go on\n\nThe run ${run.id}: ${reason}`),
          );
        if (input.thread)
          yield* step(
            "notify",
            { returns: S.Number },
            Effect.map(exec("t3", ["thread", "send", input.thread, `The program ${id} cannot go on: ${reason}`]), (r) => r.code),
          );
        return yield* stop(reason);
      }
      const n = input.milestone ?? resumed?.value.milestone ?? 1;
      const previous = input.report ?? resumed?.value.report ?? null;
      const before = input.before ?? resumed?.value.before ?? null;
      const attempt = resumed?.value.attempt ?? 1;
      // The milestone's name in keys and markers: a milestone planned again has its own epic and comments.
      const m = attempt > 1 ? `m${n}.${attempt}` : `m${n}`;
      // What going on ended is told on the program's issue: the owner learns of it there, not from a run that is gone.
      if (issue && ended.length)
        yield* step.try(
          "gh-resumed",
          { returns: S.String },
          comment(
            input.root,
            issue,
            marker("program", id, m, "resumed"),
            `## The program goes on: milestone ${n} is planned again\n\nThe run ${run.id} ended what could not go on:\n\n` +
              `${ended.map((e) => `- ${e}`).join("\n")}\n\nNothing of it is merged. Milestone ${n} is planned again, on its issue.`,
          ),
        );
      // The milestone's issue says it is planned again, and the issues of the attempt before go.
      const again = resumed?.value.again ?? null;
      if (again)
        yield* step.try(
          "gh-again",
          { returns: S.Array(S.String) },
          abandon(
            input.root,
            again.ticket,
            marker("program", id, m, "again"),
            madeBy("epic", again.epic),
            `## Milestone ${n} is planned again\n\nIts attempt before did not end: ${again.how}.` +
              (ended.length ? `\n\nThe run ${run.id} of the program ended:\n\n${ended.map((e) => `- ${e}`).join("\n")}` : "") +
              `\n\nThe run ${run.id} plans milestone ${n} again, on this issue; the issues of the attempt before are closed.`,
          ),
        );
      yield* title(`${m} plan · ${headline}`);
      const prompts = yield* step(
        "prompts",
        { returns: S.Record(S.String, S.String) },
        readPrompts(new URL("./program/", import.meta.url), ["milestone"]),
      );
      // shortcut: T3 tells no thread that a run it started has ended, so the run writes to it itself; drop this once
      // T3 does.
      const tell = (name, text) =>
        input.thread
          ? step(
              name,
              { returns: S.Number },
              Effect.map(
                exec("t3", [
                  "thread",
                  "send",
                  input.thread,
                  `The program ${id} (${headline}), milestone ${n}: ${text}\n\nGive the owner this, in the language you speak with them; do nothing else.`,
                ]),
                (r) => r.code,
              ),
            )
          : Effect.void;
      const status = (name, of, to) => (of ? step.try(name, { returns: S.String }, sign(input.root, of, { status: to })) : Effect.void);
      yield* status("gh-status", issue, "In progress");
      let setup = null;
      // The program's branches on GitHub, where they have commits. A failure is told at the end and holds nothing back.
      const pushAll = (tag) =>
        Effect.gen(function* () {
          const pushed = [];
          // epic.json may name the root itself, as `root`: it is pushed once.
          for (const [name, path] of Object.entries({ root: input.root, ...setup.repos }))
            pushed.push({ name, path, ...(yield* step.try(`gh-push-${tag}-${name}`, { returns: S.Boolean }, push(path, branch, input.base ?? "HEAD"))) });
          return pushed;
        });
      // The program's branches on GitHub and a pull request per repository from each, a draft while the goal is not
      // reached; the list of them, for the issue, the owner and the thread.
      const publish = (tag, reached) =>
        Effect.gen(function* () {
          if (issue === null || setup === null) return "";
          const pulls = [];
          const live = (yield* pushAll(tag)).filter((p) => p.outcome === "failed" || p.value);
          const listed = yield* step.try(`gh-milestones-${tag}`, { returns: S.Array(S.String) }, subIssues(input.root, issue));
          const milestones = listed.outcome === "done" ? listed.value.map((url) => `- ${url}`).join("\n") : "";
          // The merge of a pull request closes the program's issue only when it lands the whole program: the goal
          // reached, one pull request, and an issue that is the program's own. Until then no body holds a word
          // that closes it, so a merge midway, or of one repository of several, leaves it open.
          const closes = reached && own && live.length === 1;
          // Each pull request closes, and so links, the issues of its own repository that the merged milestones closed.
          const done = yield* step.try(`gh-done-${tag}`, { returns: S.Array(S.String) }, doneUnder(input.root, issue));
          for (const { name, path, outcome, reason } of live) {
            const opened =
              outcome === "failed"
                ? { outcome, reason }
                : yield* step.try(
                    `gh-pull-${tag}-${name}`,
                    { returns: S.String },
                    Effect.flatMap(ofRepo(path, done.outcome === "done" ? done.value : []), (mine) =>
                      pullRequest(path, branch, {
                        title: named,
                        draft: !reached,
                        body:
                          `What the program \`${id}\` built in this repository: its branch holds the milestones merged so far.\n\n` +
                          (milestones ? `The milestones of the program:\n\n${milestones}\n\n` : "") +
                          mine.map((url) => `Closes ${url}\n`).join("") +
                          `${mine.length ? "\n" : ""}${closes ? "Closes" : "Part of"} ${issue}.`,
                      }),
                    ),
                  );
            pulls.push(`- \`${name}\`: ${opened.outcome === "done" ? opened.value : `no pull request: ${opened.reason}`}`);
          }
          return `\n\n🔀 **Pull requests${reached ? "" : " (drafts)"}**\n\n${pulls.join("\n") || "(none: no repository has commits)"}`;
        });
      // The end of the program on GitHub: the pull requests, and the list of them on the program's issue and, as its
      // result, for the thread.
      const land = (reached, note) =>
        Effect.gen(function* () {
          if (issue === null || setup === null) return "";
          const list = yield* publish("end", reached);
          if (reached) yield* status("gh-status-end", issue, "In review");
          yield* step.try(
            "gh-end",
            { returns: S.String },
            comment(
              input.root,
              issue,
              marker("program", id, "end", run.id),
              `## The program \`${id}\`: ${reached ? "the goal is reached" : `ended at milestone ${n}`}\n\n${reached ? "🏁" : "⏸️"} ${note}${list}`,
            ),
          );
          return list;
        });
      const end = (reason) =>
        Effect.flatMap(land(false, reason), (pulls) => Effect.flatMap(tell("notify", `${reason}${pulls}`), () => stop(reason)));

      const placed = yield* step.try("setup", { returns: Setup }, setupOf(input.root, branch, input.base));
      if (placed.outcome === "failed") return yield* end(placed.reason);
      if (input.issue && read.outcome === "failed") return yield* end(`the issue ${input.issue} cannot be read: ${read.reason}`);
      setup = placed.value;
      const where =
        `The program's work is on the branch ${branch} of the root and of every repository; the roadmap is ` +
        `${setup.roadmap} in ${setup.worktree}.` +
        (issue ? ` The program on GitHub: ${issue}` : ` It is not on GitHub: ${read.reason}`);

      // What the owner wrote on the program's issue since an architect last read it (`unread` of lib/github.mjs). It is
      // how the owner speaks to a program that does not stop for them. What an architect has read is in the root's
      // record of the owner's decisions: no later one is given the comment again.
      const heard = issue ? yield* step.try("heard", { returns: Said }, unread(input.root, issue)) : null;
      // Added here and not named in the prompt: a run of an older definition reads the same prompt file.
      const ownerSaid =
        `\n\n## What the owner said on the program's issue\n\nEach is a decision of the owner: act on it, and record it ` +
        `where the root keeps the owner's decisions, in the commit of the roadmap, unless it is there already.\n\n<said>\n` +
        (heard === null
          ? "(the program has no issue on GitHub)"
          : heard.outcome === "done"
            ? heard.value.map((c) => `- ${c.by}, ${c.at}: ${c.body}`).join("\n") || "(nothing new: what they said before is in the root's record of the owner's decisions)"
            : `(the issue's comments could not be read: ${heard.reason})`) +
        `\n</said>`;

      // A question that stops the program, put on its issue too: GitHub tells the owner of it. The answer is given in
      // T3; a comment there does not answer it.
      const asking = (name, spec) =>
        Effect.gen(function* () {
          if (issue) yield* step.try(`gh-${name}`, { returns: S.String }, question(input.root, issue, run.id, name, spec));
          return yield* ask(name, spec);
        });

      // The milestone: one thread of the architect, which goes on for each answer of the owner.
      let milestone = null;
      let planner = null;
      let said = "";
      for (let k = 1; k <= PLANS && milestone === null; k++) {
        const planned = yield* persist(
          `milestone-${k}`,
          (name, more) =>
            agent.try(name, {
              ...(planner
                ? { thread: planner }
                : {
                    project: input.root,
                    workspace: { type: "existing_worktree", worktreePath: setup.worktree, branch },
                    model: input.architect ?? ARCHITECT,
                    title: `${headline} · milestone ${n}`,
                  }),
              timeout: SESSION_TIMEOUT,
              quiet: QUIET,
              returns: Milestone,
              brief:
                (planner
                  ? `The owner answered: ${said}\n\nGive your result again, whole.`
                  : fill(prompts.milestone, {
                      goal: input.goal,
                      n,
                      roadmap: setup.roadmap,
                      worktree: setup.worktree,
                      branch,
                      report: previous ?? "(none: this is the first milestone)",
                      repos: Object.entries(setup.repos).map(([name, path]) => `- \`${name}\`: \`${path}\``).join("\n"),
                      quiet: QUIET,
                    }) + ownerSaid) + more,
            }),
          { runId: run.id, who: "the architect of the milestone", cwd: input.root, issue, thread: input.thread, where },
        );
        if (planned === null) return yield* end(`the owner ended the program when the architect died. ${where}`);
        planner = planned.thread;
        if (planned.value.question) {
          const answer = yield* asking(`owner-milestone-${k}`, {
            title: `Question of the architect · ${headline}`,
            kind: "owner",
            data: { question: `${planned.value.question}\n\n${where}` },
            choices: [
              { value: "answer", description: "Your answer is the reason; the architect plans again with it.", requireReason: true },
              { value: "stop", description: "End the program here. Its branches keep the work." },
            ],
          });
          if (Option.isSome(answer) && answer.value.choice === "stop") return yield* end(`the owner ended the program. ${where}`);
          said = Option.isSome(answer) ? answer.value.reason : "(left unanswered: decide it yourself and say what you chose)";
          continue;
        }
        milestone = planned.value;
      }
      if (milestone === null) return yield* end(`no milestone after ${PLANS} sessions of the architect. ${where}`);
      // Marked only now: a comment read by a session that gave no result is read again by the next run.
      if (heard?.outcome === "done" && heard.value.length > 0)
        yield* step("seen", { returns: S.Number }, markRead(input.root, heard.value.map((c) => c.id)));
      if (milestone.done) {
        const pulls = yield* land(true, milestone.note);
        yield* tell("notify", `the goal is reached, no further milestone. ${where}\n\n${milestone.note}${pulls}`);
        return { program: id, milestones: n - 1, branch, note: milestone.note };
      }

      yield* title(`${m} ${milestone.title}`);
      const ticket = issue
        ? yield* step(
            `gh-milestone-${n}`,
            { returns: S.String },
            subIssue(
              input.root,
              issue,
              marker("program", id, `m${n}`),
              `Milestone ${n}: ${milestone.title}`,
              `${milestone.task}\n\nMilestone ${n} of the program \`${id}\`, ${issue}.` +
                (before ? `\n\nThe milestone before it, ${before.issue}, was built in part and left out: ${before.rest}` : ""),
            ),
          )
        : null;
      if (ticket) {
        yield* step.try(`gh-sign-${n}`, { returns: S.String }, sign(input.root, ticket, { type: "Feature", status: "In progress" }));
        // Whoever reads the milestone that was cut finds where the program went on.
        if (before)
          yield* step.try(
            `gh-after-${n}`,
            { returns: S.String },
            comment(input.root, before.issue, marker("program", id, m, "after"), `🧩 The milestone after this one: ${ticket}`),
          );
      }
      // The architect's word to the owner (its answer to what they said, what the milestone is) and what it left out
      // for them to take on: put before them, and the program goes on without waiting. The roadmap holds where the
      // program stands and what is ahead: the root's branch is pushed for the link to it.
      const owed = milestone.decisions?.length
        ? `🙋 **Needs you**: left out of the plan, since the goal does not state them. Each is yours to take on; until ` +
          `then the program builds on what it assumes.\n\n${milestone.decisions.map((d) => `- ${d}`).join("\n")}`
        : "";
      // An empty note with nothing left to the owner is no word: nothing is posted.
      const plan = [milestone.note.trim() && `💬 ${milestone.note.trim()}`, owed].filter(Boolean).join("\n\n");
      if (plan) {
        if (issue) {
          yield* step.try(`gh-push-plan-${n}`, { returns: S.Boolean }, push(input.root, branch, input.base ?? "HEAD"));
          yield* step.try(
            `gh-plan-${n}`,
            { returns: S.String },
            comment(
              input.root,
              issue,
              marker("program", id, m, "plan"),
              `## Milestone ${n} planned: ${milestone.title}\n\n${plan}\n\n` +
                `📎 The milestone: ${ticket} · the roadmap: ${issue.split("/issues/")[0]}/blob/${branch}/${setup.roadmap}\n\n` +
                `An answer is a comment here: the architect of the next milestone reads it and marks it with 👀.`,
            ),
          );
        }
        yield* tell(
          "plan",
          `${plan}\n\n` +
            (issue
              ? `An answer is a comment on ${issue}: the architect of the next milestone reads it there and marks it with 👀.`
              : `The program is not on GitHub: an answer is a line in ${setup.roadmap} on ${branch}, where the architect of the next milestone reads it.`),
        );
      }
      const built = yield* child(`epic-${n}`, run.id, EPIC, `${id}/${m}`, {
        ...(input.epic ?? {}),
        root: input.root,
        task: milestone.task,
        base: branch,
        worktrees: setup.places,
        ...(ticket ? { issue: ticket, push: false } : {}),
        ...(input.thread ? { watcher: input.thread } : {}),
      }, { runId: run.id, cwd: input.root, issue, thread: input.thread, where }, (runId) =>
        Effect.flatMap(step(`epic-${n}/kept`, { returns: S.Void }, Effect.asVoid(epicOf(run.id).set(runId))), () => title(`${m} · epic ${runId} · ${milestone.title}`)),
      );
      const stored = yield* step(
        `epic-${n}/result`,
        { returns: S.NullOr(EpicResult) },
        Effect.map(resultOf(built.runId, EpicResult).get, (result) => (Option.isSome(result) ? result.value : null)),
      );
      const passed = stored?.disposition === "passed";
      const outcome = stored ? `${stored.disposition}: ${stored.outcome}` : `its run ${built.runId} ${built.outcome} with no result`;

      // What happens to the milestone's work. The owner sees one that did not pass, and one that passed only when they
      // asked to see the milestones and this one has something to show; any other is merged unasked.
      const look = stored !== null && (!passed || (input.autoMerge === false && milestone.review !== false));
      let choice = stored && !look ? "merge" : "stop";
      let reason = "";
      if (look) {
        // The milestone's stand stays up while the owner decides: they try the work instead of reading its code.
        const stand = stored.stand ?? null;
        const standStep = (name, command) =>
          step(name, { returns: Ran }, Effect.map(onStand(stand, command), (r) => ({ code: r.code, tail: r.out.slice(-3000) })));
        // Kept for `onEnd`: a run cancelled while the owner decides stops the stand.
        if (stand) yield* step(`stand-${n}`, { returns: S.Void }, Effect.asVoid(standOf(run.id).set(stand)));
        const up = stand ? yield* standStep(`stand-up-${n}`, stand.up) : null;
        // What the owner merges: the milestone's diff over the program's branch, and the pull requests it joins.
        const diffs = [];
        if (issue)
          for (const r of stored.repos) {
            const shown = yield* step.try(`gh-diff-${n}-${r.repo}`, { returns: S.NullOr(S.String) }, compare(r.path, branch, stored.branch, r.head));
            if (shown.outcome === "failed" || shown.value) diffs.push(`- \`${r.repo}\`: ${shown.outcome === "done" ? shown.value : shown.reason}`);
          }
        const drafts = yield* publish(`ask-${n}`, false);
        yield* status(`gh-review-${n}`, ticket, "In review");
        const material = [
          up === null
            ? "No stand: the root's t3.json has no script named stack-up."
            : up.code === 0
              ? `The stand is up until you answer:\n\n${up.tail}`
              : `The stand did not start (\`${stand.up}\` exited ${up.code}):\n\n${up.tail}`,
          stand ? `What QA saw, in pictures: ${stand.env.EPIC_EVIDENCE}` : "",
          `The work, on ${stored.branch}:\n${stored.repos.map((r) => `- \`${r.repo}\`: ${r.worktree}${r.issue ? `, ${r.issue}` : ""}`).join("\n")}`,
          diffs.length ? `What merging it adds to ${branch}:\n${diffs.join("\n")}` : "",
          ticket ? `The milestone on GitHub: ${ticket}` : "",
          issue ? `The program on GitHub: ${issue}${drafts}` : `The program is not on GitHub: ${read.reason}`,
        ]
          .filter(Boolean)
          .join("\n\n");
        const answer = yield* asking(`owner-merge-${n}`, {
          title: `Milestone ${n} ${passed ? "passed" : "did not pass"} · ${headline}`,
          kind: "owner",
          // The decision comes first: the summary below it is a report, and read alone it asks nothing.
          data: {
            question:
              `${passed ? `Milestone ${n} passed, and you asked to see it` : `Milestone ${n} did not pass (${outcome})`}: ` +
              `merge it into ${branch}, drop it, or stop the program? The program waits for your answer.\n\n` +
              `${milestone.title}\n\n${material}\n\n## The summary of its epic\n\n${stored.summary ?? "(none)"}`,
          },
          choices: [
            { value: "merge", description: "Take it into the program's branches as it is; a reason goes to the architect of the next milestone." },
            { value: "drop", description: "Leave it out: the next milestone starts without it. A reason goes to the architect." },
            { value: "stop", description: "End the program here. The milestone's branch keeps its work." },
          ],
        });
        if (up !== null && stand.down) yield* standStep(`stand-down-${n}`, stand.down);
        // A question withdrawn unanswered ends the program: merging is the owner's word.
        choice = Option.isSome(answer) ? answer.value.choice : "stop";
        reason = (Option.isSome(answer) && answer.value.reason?.trim()) || "";
      }
      if (choice === "stop")
        return yield* end(`${milestone.title}: ${outcome}. Not merged${stored ? `, its work is on ${stored.branch}` : ""}. ${where}`);
      // The milestone's issue and those of its repositories, closed with what became of the work.
      const closeAll = (reason, note) =>
        Effect.gen(function* () {
          if (ticket === null) return;
          const mark = marker("program", id, m, "closed");
          for (const r of stored.repos.filter((r) => r.issue))
            yield* step.try(`gh-close-${r.repo}`, { returns: S.String }, close(r.path, r.issue, mark, note([r]), reason));
          yield* step.try("gh-close", { returns: S.String }, close(input.root, ticket, mark, note(stored.repos), reason));
        });
      const rest = stored.rest ?? null;
      if (choice === "merge") {
        // Settled in the same step: a run that goes on after this one starts with the next milestone, also one that
        // stopped before its epic ran.
        yield* step(`merge-${n}`, { returns: S.Number }, Effect.tap(mergeOf(setup, branch, stored), () => settledOf(id, n).set("merged")));
        yield* closeAll(
          "completed",
          (repos) =>
            `Merged into \`${branch}\`:\n\n${repos.map((r) => `- \`${r.repo}\` at ${r.head}`).join("\n")}\n\n${outcome}` +
            (rest ? `\n\n🧩 **Built in part.** Left for a later milestone:\n\n${rest}` : ""),
        );
      } else {
        yield* step(`home-${n}`, { returns: S.Number }, Effect.tap(homeAll(setup, branch), () => settledOf(id, n).set("dropped")));
        yield* closeAll("not planned", () => `Dropped: \`${branch}\` is without this work, which stays on \`${stored.branch}\`.\n\n${outcome}`);
      }

      // For the architect of the next milestone: the whole summary of the epic.
      const report =
        `Milestone ${n}, "${milestone.title}": ${outcome}. ` +
        (choice === "merge" ? `It is merged into ${branch}.` : `The owner dropped it: ${branch} is without its work, which stays on ${stored.branch}.`) +
        (ticket ? ` Its issue: ${ticket}` : "") +
        (reason ? `\nThe owner said: ${reason}` : "") +
        (choice === "merge" ? leftOut(rest) : "") +
        `\n\n${stored.summary ?? ""}`;
      // For the owner, on the program's issue and in the thread: what was done and what they owe, in short; the rest
      // is on the milestone's issue. An epic that left no such head (its summary failed) is shown by its summary.
      const pulls = choice === "merge" ? yield* publish(`m${n}`, false) : "";
      const short =
        [
          `${passed ? "✅" : "⚠️"} ${outcome}; ${choice === "merge" ? `merged into \`${branch}\`` : `dropped by the owner: its work stays on \`${stored.branch}\``}.` +
            `\n\n${stored.brief?.done ?? stored.summary ?? ""}`.trimEnd(),
          stored.brief?.owner.length ? `🙋 **Needs you**\n\n${stored.brief.owner.map((o) => `- ${o}`).join("\n")}` : "",
          choice === "merge" && rest ? `🧩 **Left for a later milestone**\n\n${rest}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");
      const more = ticket ? `\n\n📎 The plan, the whole summary and what QA found: ${ticket}` : "";
      // With the tokens its sessions spent (lib/usage.mjs); a count that fails leaves the report without them.
      if (issue) {
        const tokens = yield* step.try(
          `usage-${n}`,
          { returns: S.String },
          Effect.flatMap(exec("node", [fileURLToPath(new URL("./lib/usage.mjs", import.meta.url)), run.id], homedir()), (r) =>
            r.code === 0 ? Effect.succeed(r.stdout.trim()) : Effect.fail(new Error(`lib/usage.mjs: ${r.out.trim()}`)),
          ),
        );
        const spent = tokens.outcome === "done" ? `\n\n${tokens.value}` : "";
        yield* step.try(
          `gh-report-${n}`,
          { returns: S.String },
          comment(input.root, issue, marker("program", id, m, "report"), `## Milestone ${n} ${choice === "merge" ? "merged" : "dropped"}: ${milestone.title}\n\n${short}${pulls}${more}${spent}`),
        );
      }
      if (left <= 1) return yield* end(`"${milestone.title}"\n\n${short}${more}\n\nThe run's limit of milestones is reached; start the program again with "program": "${id}" to go on. ${where}`);
      const next = yield* step(
        "next",
        { returns: S.String },
        startRun(PROGRAM, `${id}/m${n + 1}`, {
          ...input,
          ...(issue ? { issue } : {}),
          program: id,
          milestone: n + 1,
          milestones: left - 1,
          report,
          before: choice === "merge" && ticket && rest ? { issue: ticket, rest } : null,
        }),
      );
      yield* tell("notify", `"${milestone.title}"\n\n${short}${pulls}${more}\n\nThe next milestone is the run ${next}. ${where}`);
      return { program: id, milestone: n, choice, next };
    }),
);
