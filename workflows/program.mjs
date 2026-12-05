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
// - A run given `program` without `milestone` (the owner going on after the limit of milestones or a stop) goes on
//   after the last milestone whose epic ran, with a report of how it ended (`resumeOf`).
// - The program shows on GitHub (lib/github.mjs), on `issue`, the program's issue in the root repository, or on one it
//   opens there itself when given none (`ownIssue`). A milestone is a sub-issue of it, and its epic hangs the
//   repositories' issues under the milestone. That epic opens no pull request, since its work lands in the program's
//   branches: a milestone that is merged or dropped is a comment on the program's issue, and a merged one pushes the
//   branches, keeps a pull request per repository from `program/<id>` (a draft until the goal is reached) and closes
//   its issues. A question to the owner names the issue, the pull requests and the milestone's diff on GitHub.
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
  close,
  comment,
  gh,
  markRead,
  marker,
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
import { persist } from "./lib/persist.mjs";
import { child, exec, fill, git, readPrompts, resultOf, scriptsOf, startRun } from "./lib/shell.mjs";

const { workflow, step, agent, ask, stop, title, subject } = T3;
const S = Schema;

const EPIC = "epic"; // the workflow of a milestone
const PROGRAM = "program"; // this workflow, as the next run is started
const Model = S.Struct({
  instanceId: S.String,
  model: S.String,
  options: S.optional(S.Array(S.Struct({ id: S.String, value: S.Union([S.String, S.Boolean]) }))),
});
const ARCHITECT = { instanceId: "claude-coder", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
const SESSION_TIMEOUT = "1 hour";
const QUIET = "10 minutes";
const STACK_TIMEOUT_MS = 60 * 60_000; // as in epic.mjs: a stack may be a deployment
const PLANS = 3; // sessions of the architect on one milestone: the first, and one per answer of the owner
const MILESTONE_KEY = /\/m(\d+)$/; // the key of a milestone's epic, and of the program run that plans it: <id>/m<n>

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

// Where a program stands, for a run that goes on with it: the milestone after the last one whose epic ran (its key
// `<id>/m<n>` is taken for good), and how that one ended. Refused while a run of the program or its epic is under way.
const Resume = S.Struct({ milestone: S.Number, report: S.NullOr(S.String), before: S.optional(S.NullOr(Before)) });
const resumeOf = (id, self, branch) =>
  Effect.gen(function* () {
    // The first run of a program has the owner's key; its id starts with the program's id.
    const programs = (yield* T3.runs({ workflow: PROGRAM })).filter((r) => r.id.startsWith(id) || r.key.startsWith(`${id}/`));
    const epics = (yield* T3.runs({ workflow: EPIC, keyPrefix: `${id}/m` })).filter((r) => MILESTONE_KEY.test(r.key));
    const busy = [...programs, ...epics].filter((r) => r.id !== self && r.endedAt === null);
    if (busy.length > 0)
      return yield* Effect.fail(new Error(`the program ${id} is still under way: ${busy.map((r) => `${r.workflow} ${r.id} (${r.status})`).join(", ")}`));
    if (epics.length === 0) return { milestone: 1, report: null };
    const n = (r) => Number(MILESTONE_KEY.exec(r.key)[1]);
    const last = epics.reduce((a, b) => (n(b) > n(a) ? b : a));
    const result = yield* resultOf(last.id, EpicResult).get;
    if (Option.isNone(result))
      return { milestone: n(last) + 1, report: `Milestone ${n(last)}: its epic ${last.id} ended (${last.status}) with no result; it is not merged.` };
    const epic = result.value;
    let merged = true;
    for (const { path, head } of epic.repos)
      merged &&= (yield* exec("git", ["merge-base", "--is-ancestor", head, branch], path)).code === 0;
    return {
      milestone: n(last) + 1,
      report:
        `Milestone ${n(last)}: ${epic.disposition}: ${epic.outcome}. ` +
        (merged ? `It is merged into ${branch}.` : `It is not merged: ${branch} is without its work, which stays on ${epic.branch}.`) +
        (epic.issue ? ` Its issue: ${epic.issue}` : "") +
        leftOut(epic.rest) +
        `\n\n${epic.summary ?? ""}`,
      before: merged && epic.issue && epic.rest ? { issue: epic.issue, rest: epic.rest } : null,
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
    version: 12,
    payload: Payload,
    asks: { owner: "Question of a program" },
    // The milestone's epic is a run of its own, started through the CLI: T3 cancels no such run with the program, so
    // it does.
    onEnd: (input, end) =>
      Effect.gen(function* () {
        if (end.outcome !== "cancelled") return;
        // One milestone's epic runs at a time; a run that goes on learns its number only in a step.
        const id = input.program ?? end.id.slice(0, 8);
        for (const epic of yield* T3.runs({ workflow: EPIC, keyPrefix: `${id}/m` }))
          if (MILESTONE_KEY.test(epic.key) && epic.endedAt === null)
            yield* T3.cancel(epic.id, `the program run ${end.id} was cancelled`);
      }),
  },
  (input, run) =>
    Effect.gen(function* () {
      const id = input.program ?? run.id.slice(0, 8);
      const left = input.milestones ?? 10;
      const branch = `program/${id}`;
      const headline = yield* step("headline", { returns: S.String }, headlineOf(input.root, input.goal));
      if (input.thread) yield* subject({ threadId: input.thread });
      const resumed =
        input.program && input.milestone === undefined ? yield* step.try("resume", { returns: Resume }, resumeOf(id, run.id, branch)) : null;
      if (resumed?.outcome === "failed") {
        if (input.thread)
          yield* step(
            "notify",
            { returns: S.Number },
            Effect.map(exec("t3", ["thread", "send", input.thread, `The program ${id} cannot go on: ${resumed.reason}`]), (r) => r.code),
          );
        return yield* stop(resumed.reason);
      }
      const n = input.milestone ?? resumed?.value.milestone ?? 1;
      const previous = input.report ?? resumed?.value.report ?? null;
      const before = input.before ?? resumed?.value.before ?? null;
      yield* title(`m${n} plan · ${headline}`);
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
          for (const { name, path, outcome, reason } of live) {
            const opened =
              outcome === "failed"
                ? { outcome, reason }
                : yield* step.try(
                    `gh-pull-${tag}-${name}`,
                    { returns: S.String },
                    pullRequest(path, branch, {
                      title: named,
                      draft: !reached,
                      body:
                        `What the program \`${id}\` built in this repository: its branch holds the milestones merged so far.\n\n` +
                        (milestones ? `The milestones of the program:\n\n${milestones}\n\n` : "") +
                        `${closes ? "Closes" : "Part of"} ${issue}.`,
                    }),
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
      // how the owner speaks to a program that does not stop for them. What an architect has read is in the roadmap,
      // where it keeps the owner's decisions: no later one is given the comment again.
      const heard = issue ? yield* step.try("heard", { returns: Said }, unread(input.root, issue)) : null;
      // Added here and not named in the prompt: a run of an older definition reads the same prompt file.
      const ownerSaid =
        `\n\n## What the owner said on the program's issue\n\nEach is a decision of the owner: act on it, and commit it ` +
        `with the roadmap where the root keeps the owner's decisions, unless it is there already.\n\n<said>\n` +
        (heard === null
          ? "(the program has no issue on GitHub)"
          : heard.outcome === "done"
            ? heard.value.map((c) => `- ${c.by}, ${c.at}: ${c.body}`).join("\n") || "(nothing new: what they said before is in the roadmap)"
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

      yield* title(`m${n} ${milestone.title}`);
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
            comment(input.root, before.issue, marker("program", id, `m${n}`, "after"), `🧩 The milestone after this one: ${ticket}`),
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
              marker("program", id, `m${n}`, "plan"),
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
      const built = yield* child(`epic-${n}`, run.id, EPIC, `${id}/m${n}`, {
        ...(input.epic ?? {}),
        root: input.root,
        task: milestone.task,
        base: branch,
        worktrees: setup.places,
        ...(ticket ? { issue: ticket, push: false } : {}),
        ...(input.thread ? { watcher: input.thread } : {}),
      }, (runId) => title(`m${n} · epic ${runId} · ${milestone.title}`));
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
        const onStand = (name, command) =>
          step(
            name,
            { returns: Ran },
            Effect.map(
              exec("env", ["-i", ...Object.entries(stand.env).map(([k, v]) => `${k}=${v}`), "sh", "-c", command], stand.cwd, STACK_TIMEOUT_MS),
              (r) => ({ code: r.code, tail: r.out.slice(-3000) }),
            ),
          );
        const up = stand ? yield* onStand(`stand-up-${n}`, stand.up) : null;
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
        if (up !== null && stand.down) yield* onStand(`stand-down-${n}`, stand.down);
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
          const mark = marker("program", id, `m${n}`, "closed");
          for (const r of stored.repos.filter((r) => r.issue))
            yield* step.try(`gh-close-${r.repo}`, { returns: S.String }, close(r.path, r.issue, mark, note([r]), reason));
          yield* step.try("gh-close", { returns: S.String }, close(input.root, ticket, mark, note(stored.repos), reason));
        });
      const rest = stored.rest ?? null;
      if (choice === "merge") {
        yield* step(`merge-${n}`, { returns: S.Number }, mergeOf(setup, branch, stored));
        yield* closeAll(
          "completed",
          (repos) =>
            `Merged into \`${branch}\`:\n\n${repos.map((r) => `- \`${r.repo}\` at ${r.head}`).join("\n")}\n\n${outcome}` +
            (rest ? `\n\n🧩 **Built in part.** Left for a later milestone:\n\n${rest}` : ""),
        );
      } else {
        yield* step(`home-${n}`, { returns: S.Number }, homeAll(setup, branch));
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
          comment(input.root, issue, marker("program", id, `m${n}`, "report"), `## Milestone ${n} ${choice === "merge" ? "merged" : "dropped"}: ${milestone.title}\n\n${short}${pulls}${more}${spent}`),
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
