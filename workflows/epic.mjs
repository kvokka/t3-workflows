// epic: one feature built in several repositories at once, from the root repository that describes them.
//
//   scouts -> architect's plan, reviewed -> seams, reviewed -> a review loop per repository -> requests -> QA -> triage, and again
//
// - The root repository holds what its repositories share (the rules, the map of the system, its glossary) and `epic.json`,
//   which names them. The architect sees them from above: it gives each repository a state to reach and how that is
//   checked, never how to build it. The details are planned where the code is, by that repository's own loop.
// - The run is the hub and it is code: it waits for the loops at no cost in tokens, and the architect is a new, short
//   session at each point of decision (the plan, a QA report to take apart), fed from what the run gathered.
// - A seam is an interface between repositories. It is built before the loops start, by one session per side in turn:
//   the repository that serves it first, then each one that uses it against what the first committed, then the first
//   once more for what they lacked, and a reviewer reads all sides once. The loops then run in parallel on agreed,
//   committed code.
// - The plan is reviewed before anything is built: every reviewer of PLAN_REVIEWERS reads each draft, on two harnesses,
//   and the architect revises it, PLAN_REVIEWS times at most.
// - Every repository works in its own worktree on the branch `epic/<id>` (or in the folder `worktrees` names for it,
//   which a program keeps from milestone to milestone), each with its own agents (`epic.json` may
//   give a repository its own coder and reviewer, on another harness). A session changes only its repository and reads
//   the worktrees of the others.
// - What a repository needs from another while it works is a request on the epic's board (lib/requests.mjs): its loop
//   shows the board to every round, and after the loops the run starts again the loops that owe an answer or have one
//   to act on, until the board is settled.
// - QA is a cheap agent with a browser that reports what the running system shows for the criteria of the plan: the
//   script `stack-up` of the root's t3.json starts it from the worktrees, `stack-down` stops it. It tests nothing: the
//   acceptance tests of the repositories hold the behaviour, and the report is feedback for the architect and the
//   owner. When it shows a failure, or the stack or QA itself broke, the stack stays up and goes to the architect, who
//   finds the cause on it and sends each defect to the repository that owes it, in waves (the serving side first).
// - A start of the stack that fails is no run of QA.
// - Nothing is merged: the run leaves the branches, a summary for `thread`, and its result in the store.
// - A session that dies twice (lib/persist.mjs) is told on `issue` and to `watcher` (else `thread`), and so is one of a
//   loop, on its repository's issue.
// - With `issue`, an issue of the root repository, the epic shows on GitHub (lib/github.mjs): the plan as a comment
//   there, a sub-issue in each repository with a task (none when the root alone has one: the issue is its own), and
//   at the end the branches pushed, a pull request per repository and the list of them on the issue. A pull
//   request closes its repository's sub-issue, or the epic's issue when the root alone has a task; with several
//   repositories the epic's issue is the owner's to close. Without it nothing reaches GitHub.
// - The rules of the system are the root's (`docs/system/`, as the skill house-rules lays it out) and reach every
//   session that builds, in its prompt: those for every task always, a topic only to the tasks the architect gives it
//   to, and the others as a list of when each applies.
//
// The prompts are in epic/, read at the start of each run; epic/README.md describes the whole design.
//
//   t3 workflow start epic --key <unique> --input '{"root":"/abs/root","thread":"<id>","task":"..."}'
//   t3 workflow start epic --key <unique> --input '{"root":"/abs/root","thread":"<id>","issue":"https://github.com/<org>/<root>/issues/<n>"}'
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { Issue, abandon, blockedBy, comment, madeBy, marker, mergeOrder, pullRequest, push, question, readIssue, sign, subIssue } from "./lib/github.mjs";
import { child, persist } from "./lib/persist.mjs";
import { Board, board, unanswered, unseen } from "./lib/requests.mjs";
import {
  LoopResult,
  STACK_TIMEOUT_MS,
  Parent,
  bullets,
  exec,
  fill,
  git,
  onStand,
  readPrompts,
  resultOf,
  scriptsOf,
  signalParent,
  standOf,
} from "./lib/shell.mjs";

const { workflow, step, agent, ask, stop, title, subject } = T3;
const S = Schema;

const LOOP = "review-loop"; // the workflow of a repository's part
const Model = S.Struct({
  instanceId: S.String,
  model: S.String,
  options: S.optional(S.Array(S.Struct({ id: S.String, value: S.Union([S.String, S.Boolean]) }))),
});
const ARCHITECT = { instanceId: "claude-coder", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
const SCOUT = { instanceId: "claude-coder", model: "claude-sonnet-5-5", options: [{ id: "effort", value: "high" }] };
const SEAM = { instanceId: "claude-coder", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
const QA = { instanceId: "claude-coder", model: "claude-sonnet-5-5", options: [{ id: "effort", value: "high" }] };
const SUMMARIZER = { instanceId: "codex-coder", model: "gpt-6.1-terra", options: [{ id: "reasoningEffort", value: "high" }] };
// Each draft of a plan is read by every one of them, in parallel, on two harnesses.
const PLAN_REVIEWERS = [
  { instanceId: "claude-coder", model: "claude-fable-5-2", options: [{ id: "effort", value: "high" }] },
  { instanceId: "codex-coder", model: "gpt-6.2-astra", options: [{ id: "reasoningEffort", value: "high" }] },
];
const SEAM_REVIEWER = { instanceId: "codex-coder", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "high" }] };

const SESSION_TIMEOUT = "1 hour";
const SCOUT_TIMEOUT = "30 minutes";
const REVIEW_TIMEOUT = "30 minutes"; // a review of a plan or a seam reads and writes nothing
// How long a session may stay silent between turns (it waits for its background work) before it is asked for its result.
const QUIET = "10 minutes";
// What the stack scripts keep of the server's environment.
const STACK_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR", "DOCKER_HOST", "XDG_RUNTIME_DIR"];
const PLANS = 4; // sessions of the architect on one plan: the first, and one per answer of the owner
const PLAN_REVIEWS = 2; // rounds of review a plan gets at most, each but a passing one followed by a session of the architect
const LOOP_ROUNDS = 10; // the default rounds of review-loop, which the architect sizes the tasks by
const RECONCILES = 3; // times the board of requests is settled in a row
const STARTS = 2; // starts of the stack that may fail without taking a run of QA
const FOLLOW_ROUNDS = 4; // the rounds of a loop started again for a request, an answer or a defect

const Payload = S.Struct({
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
const Config = S.Struct({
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
const Stack = S.Struct({ up: S.NullOr(S.String), down: S.NullOr(S.String) });
const Digest = S.Struct({ involved: S.Boolean, digest: S.String });
const Plan = S.Struct({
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
const PlanReview = S.Struct({ verdict: S.Literals(["pass", "revise"]), findings: S.String });
const SeamReview = S.Struct({ fixes: S.Array(S.Struct({ repo: S.String, fix: S.String })), note: S.String });
const Side = S.Struct({ summary: S.String, files: S.Array(S.String), gaps: S.Array(S.String) });
const Place = S.Struct({ path: S.String, base: S.String });
const Ran = S.Struct({ code: S.Number, tail: S.String });
const Verdict = S.Struct({
  verdict: S.Literals(["pass", "fail"]),
  criteria: S.Array(
    S.Struct({ criterion: S.String, state: S.Literals(["pass", "fail", "unverified"]), evidence: S.String }),
  ),
  report: S.String,
});
// `done` and `owner` are what a program's issue shows of a milestone; `details` stays with the epic.
const Summary = S.Struct({ done: S.String, owner: S.Array(S.String), details: S.String });
const Triage = S.Struct({
  waves: S.Array(S.Array(S.Struct({ repo: S.String, task: S.String }))),
  note: S.String,
});
const fixLines = (waves) =>
  waves.map((tasks, w) => `## Wave ${w + 1}\n\n${tasks.map((t) => `### \`${t.repo}\`\n${t.task}`).join("\n\n")}`).join("\n\n");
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

const configOf = (root) =>
  Effect.gen(function* () {
    const text = yield* Effect.tryPromise({
      try: () => readFile(join(root, "epic.json"), "utf8"),
      catch: (cause) =>
        new Error(
          `${root} has no readable epic.json (${cause.message}): the root repository names its repositories there, ` +
            `as {"repos": {"<name>": {"path": "<folder, relative to the root>", "about": "<what it is>"}}}.`,
        ),
    });
    const repos = {};
    for (const [name, repo] of Object.entries(JSON.parse(text).repos ?? {})) {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(name))
        return yield* Effect.fail(new Error(`epic.json: "${name}" is no name of a repository (a-z, 0-9, - and _)`));
      const path = resolve(root, repo.path);
      // The root's worktree is kept as `root`: a second name for it would give one tree two loops.
      if ((name === "root") !== (path === resolve(root)))
        return yield* Effect.fail(new Error(`epic.json: the name "root" and the path "." go together, for the root repository itself`));
      yield* git(path, "rev-parse", "--git-dir");
      repos[name] = { ...repo, path, about: repo.about ?? "" };
    }
    if (Object.keys(repos).length === 0) return yield* Effect.fail(new Error("epic.json names no repositories"));
    return { repos };
  });

// A repository's worktree of the epic, on the epic's branch from `base`. T3 makes none here: an agent step makes a
// worktree only together with its first session, and a loop needs the place before its first coder.
// In `place`, a folder the caller keeps, the branch is checked out instead: what the work before left there that git
// does not track (a build cache) serves this epic, and one folder holds it for all of them.
// shortcut: the worktrees go under ~/.t3/worktrees, T3's default; read T3's own folder once T3CODE_HOME is set here.
const worktreeOf = (repo, branch, base, place) =>
  Effect.gen(function* () {
    const path = place ?? join(homedir(), ".t3", "worktrees", basename(repo), branch.replace("/", "-"));
    const listed = `${yield* git(repo, "worktree", "list", "--porcelain")}\n`.includes(`worktree ${path}\n`);
    if (place && !listed) return yield* Effect.fail(new Error(`${place} is no worktree of ${repo}`));
    const made = place ? (yield* git(path, "rev-parse", "--abbrev-ref", "HEAD")) === branch : listed;
    if (!made) {
      const start = yield* git(repo, "rev-parse", "--verify", `${base ?? "HEAD"}^{commit}`);
      const exists = (yield* exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo)).code === 0;
      if (place) yield* git(path, "switch", ...(exists ? [branch] : ["-c", branch, start]));
      else yield* git(repo, "worktree", "add", ...(exists ? [path, branch] : ["-b", branch, path, start]));
    }
    if (!made && !place) {
      // What T3 runs in a worktree it makes itself.
      for (const script of (yield* scriptsOf(path)).filter((s) => s.runOnWorktreeCreate)) {
        const ran = yield* exec("sh", ["-c", script.command], path, STACK_TIMEOUT_MS);
        if (ran.code !== 0)
          return yield* Effect.fail(new Error(`${script.name} in ${path} exited ${ran.code}: ${ran.out.slice(-2000)}`));
      }
    }
    // The base is where the branch left the history it started from, also when the step runs again.
    return { path, base: yield* git(path, "merge-base", "HEAD", base ?? (yield* git(repo, "rev-parse", "HEAD"))) };
  });

// The rules of the system, read in the root's worktree: the files that hold for every task, and the topics, each for the
// tasks its line `When:` names. A root without them runs as before.
const ALWAYS = ["docs/system/rules.md", "docs/system/overview.md"];
const TOPICS = "docs/system/rules";
const SystemRules = S.Struct({
  always: S.Array(S.Struct({ file: S.String, text: S.String })),
  topics: S.Array(S.Struct({ name: S.String, file: S.String, when: S.String, text: S.String })),
});
const absent = (cause) => cause?.code === "ENOENT";
const rulesOf = (root) =>
  Effect.tryPromise({
    try: async () => {
      const always = [];
      for (const file of ALWAYS)
        try {
          always.push({ file, text: await readFile(join(root, file), "utf8") });
        } catch (cause) {
          if (!absent(cause)) throw cause;
        }
      const listed = await readdir(join(root, TOPICS)).catch((cause) => (absent(cause) ? [] : Promise.reject(cause)));
      const topics = [];
      for (const name of listed.filter((n) => n.endsWith(".md")).sort()) {
        const file = `${TOPICS}/${name}`;
        const text = await readFile(join(root, file), "utf8");
        const when = /^When: (.+)$/m.exec(text)?.[1];
        if (!when) throw new Error(`${file} has no line "When: <the tasks it binds>": no task could be given it`);
        topics.push({ name: name.slice(0, -3), file, when, text });
      }
      return { always, topics };
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });
const topicLines = (topics) => topics.map((t) => `- \`${t.name}\` (\`${t.file}\`): ${t.when}`).join("\n");
// What a session is told of the rules: the text of those it is given, and when each of the others applies.
const rulesText = (rules, given, root) => {
  const rest = rules.topics.filter((t) => !given.includes(t.name));
  return (
    [
      ...[...rules.always, ...rules.topics.filter((t) => given.includes(t.name))].map(
        (r) => `<rules file="${r.file}">\n${r.text.trim()}\n</rules>`,
      ),
      rest.length > 0 &&
        `Not given to this task, each binding the work that comes under its line: read the file in \`${root}\` before such work.\n${topicLines(rest)}`,
    ]
      .filter(Boolean)
      .join("\n\n") || "(none: the root of the system keeps no shared rules)"
  );
};

const numbered = (lines) => lines.map((line, i) => `${i + 1}. ${line}`).join("\n");
// A criterion carries its own number, the one of the root's document of criteria: the run gives it no other.
const listed = (lines) => lines.map((line) => `- ${line}`).join("\n");
// The groups of a report to the owner, each led by one sign.
const needs = (owner) => (owner.length > 0 ? `🙋 **Needs the owner**\n\n${listed(owner)}\n\n` : "");
const seamLines = (seams) =>
  seams.map((s) => `- \`${s.provider}\` serves ${s.consumers.map((c) => `\`${c}\``).join(", ")}: ${s.need}`).join("\n") || "(none)";

export default workflow(
  "epic",
  {
    version: 19,
    payload: Payload,
    asks: { owner: "Question of an epic" },
    // A cancelled run cleans up after itself: the loops are runs of their own, which T3 does not cancel with the epic;
    // the stand goes down; and the issue says how the run ended and closes the issues it made, the thread hears of it.
    onEnd: (input, end) =>
      Effect.gen(function* () {
        if (end.outcome === "cancelled") {
          for (const loop of yield* T3.runs({ workflow: LOOP, keyPrefix: `${end.id}/` }))
            if (loop.endedAt === null) yield* T3.cancel(loop.id, `the epic run ${end.id} was cancelled`);
          // The stand once: an `onEnd` that runs again finds it gone, and leaves alone the stand of a later epic in the
          // same folders (a program's).
          const stand = Option.getOrNull(yield* standOf(end.id).get);
          const down = stand?.down ? yield* onStand(stand, stand.down) : null;
          if (stand) yield* standOf(end.id).delete;
          const stood = (yield* T3.runs({ workflow: "epic" })).find((r) => r.id === end.id)?.title;
          const text =
            `## The epic \`${end.id.slice(0, 8)}\` was cancelled\n\n${end.reason ?? "No reason was given."}` +
            (stood ? ` It stood at: ${stood}.` : "") +
            `\n\nIts work stays on the branch \`epic/${end.id.slice(0, 8)}\` of each repository; nothing of it is merged. ` +
            (down ? (down.code === 0 ? "Its stand is stopped. " : `Its stand did not stop (\`${stand.down}\` exited ${down.code}):\n\n${down.out.slice(-2000)}\n\n`) : "") +
            "The issues it made for its repositories are closed.";
          yield* signalParent(input.parent, end);
          if (input.issue) yield* abandon(input.root, input.issue, marker("epic", end.id, "ended"), madeBy("epic", end.id), text);
          // Last: a send that fails fails the `onEnd`, which T3 shows, and its next try sends only this again.
          if (input.thread) {
            const sent = yield* exec("t3", ["thread", "send", input.thread, `${text}\n\nGive the owner this, in the language you speak with them; do nothing else.`], homedir());
            if (sent.code !== 0) return yield* Effect.fail(`the thread ${input.thread} was not told: ${sent.out.trim()}`);
          }
          return;
        }
        yield* signalParent(input.parent, end);
      }),
  },
  (input, run) =>
    Effect.gen(function* () {
      const id = run.id.slice(0, 8);
      const branch = `epic/${id}`;
      const cycles = input.cycles ?? 2;
      const read = input.issue ? yield* step.try("issue", { returns: Issue }, readIssue(input.root, input.issue)) : null;
      const issue = read?.outcome === "done" ? read.value.url : null;
      const task = input.task ?? (issue ? `${read.value.title}\n\n${read.value.body}` : "");
      const headline = task.trim().split("\n")[0].slice(0, 70);
      const architect = input.architect ?? ARCHITECT;
      const prompts = yield* step(
        "prompts",
        { returns: S.Record(S.String, S.String) },
        readPrompts(new URL("./epic/", import.meta.url), [
          "scout",
          "architect",
          "plan-review",
          "seam",
          "seam-review",
          "repo-task",
          "qa",
          "triage",
          "summary",
        ]),
      );
      if (input.thread) yield* subject({ threadId: input.thread });
      yield* title(`plan · ${headline}`);

      // What the run gathered, for the summary and the architect's later sessions. All of it is rebuilt on a replay
      // from the stored results of the steps.
      const log = [];
      const places = {}; // repository -> its worktree and base, the root as "root"
      const last = {}; // repository -> the last run of its loop
      const tickets = {}; // repository -> its sub-issue of `issue`; none when the root alone has a task
      let plan = null;
      let outline = ""; // the plan as the owner reads it
      let verdict = ""; // what the last run of QA found
      let cause = ""; // what the architect found behind it
      let stand = null; // the stack scripts and their environment, once QA can run
      let asked = 0; // the questions the run asked, to name them

      const finish = (disposition, outcome) =>
        Effect.gen(function* () {
          const repos = [];
          for (const [repo, place] of Object.entries(places))
            repos.push({
              repo,
              path: repo === "root" ? input.root : config.value.repos[repo].path,
              worktree: place.path,
              head: (yield* step(`end-tree-${repo}`, { returns: S.String }, git(place.path, "rev-parse", "HEAD"))),
              issue: tickets[repo] ?? null,
              pull: null,
            });
          let summary = null;
          let brief = null;
          const rest = plan?.rest?.trim() || null;
          if (places.root) {
            const summed = yield* agent.try("summary", {
              project: input.root,
              workspace: { type: "existing_worktree", worktreePath: places.root.path, branch },
              model: input.summarizer ?? SUMMARIZER,
              title: `${headline} · summary`,
              timeout: "20 minutes",
              returns: Summary,
              brief: fill(prompts.summary, {
                outcome,
                task,
                branch,
                places: repos.map((r) => `- \`${r.repo}\`: \`${r.worktree}\`, at ${r.head}`).join("\n"),
                landing:
                  issue && plan && input.push !== false
                    ? "Right after your summary the workflow pushes these branches and opens a pull request for each, and " +
                      "lists them under it: say nothing of pushing or of pull requests."
                    : "The branches are local: nothing is pushed.",
                log: log.join("\n\n") || "(nothing)",
              }),
            });
            if (summed.outcome === "done") brief = { done: summed.value.done, owner: summed.value.owner };
            summary = brief ? `${brief.done}\n\n${needs(brief.owner)}${summed.value.details}` : `(no summary: ${summed.reason})`;
          }
          // GitHub, once the plan is on the issue. A failure here is told in the comment and never holds the result back.
          if (issue && plan) {
            const pulls = [];
            const landing =
              input.push === false
                ? []
                : [...new Set(["root", ...mergeOrder(plan.repos.map((r) => r.repo), plan.seams)])].flatMap((name) => repos.filter((r) => r.repo === name));
            for (const repo of landing) {
              const name = repo.repo;
              const part = plan.repos.find((r) => r.repo === name);
              const pushed = yield* step.try(`gh-push-${name}`, { returns: S.Boolean }, push(repo.worktree, branch, places[name].base));
              if (pushed.outcome === "done" && !pushed.value) continue;
              const opened =
                pushed.outcome === "failed"
                  ? pushed
                  : yield* step.try(
                      `gh-pull-${name}`,
                      { returns: S.String },
                      pullRequest(repo.worktree, branch, {
                        title: plan.title,
                        draft: disposition !== "passed",
                        body:
                          // When the root alone has a task, the epic's issue is its ticket.
                          (part
                            ? `${part.task}\n\nDone when: ${part.done}\n\nCloses ${tickets[name] ?? issue}`
                            : `What the repositories share, as the epic changed it: ${plan.root}`) +
                          `\n\nPart of ${issue}, built by the epic \`${id}\`: ${outcome}.`,
                      }),
                    );
              if (opened.outcome === "done") repo.pull = opened.value;
              pulls.push(`\`${name}\`: ${opened.outcome === "done" ? opened.value : `no pull request: ${opened.reason}`}`);
            }
            yield* step.try(
              "gh-end",
              { returns: S.String },
              comment(
                input.root,
                issue,
                marker("epic", run.id, "end"),
                `## The epic \`${id}\` ${disposition}: ${outcome}\n\n${disposition === "passed" ? "✅" : "⚠️"} ${summary ?? ""}\n\n` +
                  (rest ? `🧩 **Not built here, for a later epic**\n\n${rest}\n\n` : "") +
                  (input.push === false
                    ? `The work is on the branch \`${branch}\` of each repository, not pushed.`
                    : `🔀 **Pull requests${disposition === "passed" ? "" : " (drafts)"}, in the order to merge**\n\n` +
                      (numbered(pulls) || "(none: no repository has commits)")) +
                  (verdict ? `\n\n<details><summary>What QA found</summary>\n\n${verdict}\n\n</details>` : "") +
                  (cause ? `\n\n<details><summary>What the architect found behind it</summary>\n\n${cause}\n\n</details>` : ""),
              ),
            );
            // The owner's turn: the pull requests wait for their review. Under a program the issue is a milestone's,
            // and the program says where it stands.
            if (input.push !== false && disposition === "passed" && repos.some((r) => r.pull))
              yield* step.try("gh-review", { returns: S.String }, sign(input.root, issue, { status: "In review" }));
          }
          yield* step(
            "result",
            { returns: S.Void },
            Effect.asVoid(resultOf(run.id, EpicResult).set({ disposition, outcome, branch, repos, summary, brief, rest, issue, stand })),
          );
          // The worktrees the run made itself go once the work passed and is whole on GitHub: a build folder in each is
          // what fills a disk. git refuses one with changes it does not hold, and that one stays.
          const landed = disposition === "passed" && repos.some((r) => r.pull) && repos.every((r) => r.pull || r.head === places[r.repo].base);
          const gone = new Set(); // the repositories whose worktree is removed
          if (landed && !input.worktrees)
            for (const r of repos)
              if ((yield* step.try(`worktree-${r.repo}/remove`, { returns: S.String }, git(r.path, "worktree", "remove", r.worktree))).outcome === "done")
                gone.add(r.repo);
          // shortcut: T3 tells no thread that a run it started has ended, so the run writes to it itself; drop this
          // step once T3 does.
          if (input.thread)
            yield* step(
              "notify",
              { returns: S.Number },
              Effect.map(
                exec("t3", [
                  "thread",
                  "send",
                  input.thread,
                  `The epic run ${run.id} (${headline}) has ended: ${outcome}. Its work is on the branch ${branch} of ` +
                    `each repository:\n${repos.map((r) => `- ${r.repo}: ${[!gone.has(r.repo) && r.worktree, r.pull && `pull request ${r.pull}`].filter(Boolean).join(", ") || "no commits"}`).join("\n")}\n\n${summary ?? ""}\n\n` +
                    `Give the owner this summary, in the language you speak with them; do nothing else.`,
                ]),
                (r) => r.code,
              ),
            );
          return { disposition, outcome, branch, repos, summary };
        });
      const end = (reason) => Effect.flatMap(finish("stopped", reason), () => stop(reason));
      // A question that stops the epic, put on its issue too: GitHub tells the owner of it.
      const owner = (what, text, choices) =>
        Effect.gen(function* () {
          const name = `owner-${++asked}`;
          const spec = { title: `${what} · ${headline}`, kind: "owner", data: { question: text }, choices };
          if (issue) yield* step.try(`gh-${name}`, { returns: S.String }, question(input.root, issue, run.id, name, spec));
          return yield* ask(name, spec);
        });

      const config = yield* step.try("config", { returns: Config }, configOf(input.root));
      if (config.outcome === "failed") return yield* end(config.reason);
      if (read?.outcome === "failed") return yield* end(`the issue ${input.issue} cannot be read: ${read.reason}`);
      if (!task.trim()) return yield* end("the run has no task: give `task`, or `issue` to take it from");
      const { repos } = config.value;
      const names = Object.keys(repos);
      const about = (list) => list.map((name) => `- \`${name}\`: ${repos[name].about}`).join("\n");

      // The root goes first: the architect may change what the repositories share, and they read it from this worktree.
      places.root = yield* step("worktree-root", { returns: Place }, worktreeOf(input.root, branch, input.base, input.worktrees?.root));
      const inRoot = { type: "existing_worktree", worktreePath: places.root.path, branch };
      const inRepo = (repo) => ({ type: "existing_worktree", worktreePath: places[repo].path, branch });
      // From a `base`, a checkout shows another state than the epic's (a program's milestones are on its branch): every
      // repository gets its worktree first, for its scout, its neighbours and the stack.
      if (input.base)
        for (const name of names)
          places[name] ??= yield* step(`worktree-${name}`, { returns: Place }, worktreeOf(repos[name].path, branch, input.base, input.worktrees?.[name]));

      // shortcut: every repository of epic.json is scouted; let the architect name the candidates first once a root
      // has more repositories than a feature touches.
      const digests = yield* Effect.all(
        names.map((name) =>
          agent.try(`scout-${name}`, {
            project: repos[name].path,
            ...(places[name] ? { workspace: inRepo(name) } : {}),
            model: input.scout ?? SCOUT,
            title: `${headline} · scout ${name}`,
            timeout: SCOUT_TIMEOUT,
            quiet: QUIET,
            returns: Digest,
            brief: fill(prompts.scout, { task, repo: name, about: repos[name].about, others: about(names.filter((n) => n !== name)), root: places.root.path, quiet: QUIET }),
          }),
        ),
        { concurrency: "unbounded" },
      );
      const scouted = names
        .map((name, i) =>
          digests[i].outcome === "done"
            ? `### \`${name}\`${digests[i].value.involved ? "" : " (its scout holds it is not involved)"}\n${digests[i].value.digest}`
            : `### \`${name}\`\n(no digest: ${digests[i].reason})`,
        )
        .join("\n\n");

      // The plan: one thread of the architect, which goes on for each answer of the owner.
      const known = yield* step("rules-plan", { returns: SystemRules }, rulesOf(places.root.path));
      const topics = topicLines(known.topics) || "(none: the root keeps no topics of rules)";
      let said = "(nothing yet)";
      let planner = null;
      const reviewers = input.planReviewers ?? PLAN_REVIEWERS;
      const rounds = input.rounds ?? LOOP_ROUNDS;
      let reviewed = 0; // the rounds of review the plan had
      let earlier = "(none: this is the first review)"; // what the reviews before found, and the architect's replies
      for (let n = 1; n <= PLANS + PLAN_REVIEWS && plan === null; n++) {
        const planned = yield* persist(
          `plan-${n}`,
          (name, more) =>
            agent.try(name, {
              ...(planner ? { thread: planner } : { project: input.root, workspace: inRoot, model: architect, title: `${headline} · architect` }),
              timeout: SESSION_TIMEOUT,
              quiet: QUIET,
              returns: Plan,
              brief:
                (planner
                  ? `${said}\n\nGive the plan again, whole, as your result.`
                  : fill(prompts.architect, {
                      task,
                      repos: about(names),
                      digests: scouted,
                      root: places.root.path,
                      branch,
                      rounds,
                      topics,
                      timeout: SESSION_TIMEOUT,
                      quiet: QUIET,
                    })) + more,
            }),
          {
            runId: run.id,
            who: "the architect",
            cwd: input.root,
            issue,
            thread: input.watcher ?? input.thread,
            where: `The epic plans in the root's worktree ${places.root.path}, on the branch ${branch}.`,
          },
        );
        if (planned === null) return yield* end("the owner ended the run when the architect died");
        planner = planned.thread;
        const draft = planned.value;
        const unknown = [...draft.repos.map((r) => r.repo), ...draft.seams.flatMap((s) => [s.provider, ...s.consumers])].filter(
          (name) => !names.includes(name),
        );
        // The architect may add a topic in its commit: the names are checked against the root as it left it.
        const drafted = yield* step(`rules-plan-${n}`, { returns: SystemRules }, rulesOf(places.root.path));
        const unlisted = [...new Set(draft.repos.flatMap((r) => r.rules))].filter((name) => !drafted.topics.some((t) => t.name === name));
        const outside = draft.seams.flatMap((s) => [s.provider, ...s.consumers]).filter((name) => !draft.repos.some((r) => r.repo === name));
        if (unknown.length > 0 || outside.length > 0 || unlisted.length > 0 || draft.repos.length === 0) {
          said =
            `(the workflow, not the owner) the plan cannot be run: ` +
            [
              unknown.length > 0 && `epic.json names no repository ${[...new Set(unknown)].join(", ")}`,
              outside.length > 0 && `a seam names ${[...new Set(outside)].join(", ")}, which has no task in the plan`,
              unlisted.length > 0 && `the root has no topic of rules ${unlisted.join(", ")} in ${TOPICS}/`,
              draft.repos.length === 0 && "it gives no repository a task",
            ]
              .filter(Boolean)
              .join("; ");
          continue;
        }
        const text =
          `## ${draft.title}\n\nCriteria:\n${listed(draft.criteria)}\n\n` +
          draft.repos
            .map((r) => `### \`${r.repo}\`\n${r.task}\n\nDone when: ${r.done}${r.rules.length > 0 ? `\n\nRules: ${r.rules.join(", ")}` : ""}`)
            .join("\n\n") +
          `\n\nSeams:\n${seamLines(draft.seams)}` +
          (draft.root ? `\n\nChanged in the root: ${draft.root}` : "") +
          (draft.rest?.trim() ? `\n\nNot built by this epic, for a later one: ${draft.rest.trim()}` : "") +
          (draft.decisions?.length ? `\n\nFor the owner, left out of the plan:\n${listed(draft.decisions)}` : "");
        // A plan with an open question waits for the owner's answer before it is reviewed.
        if (!draft.question && reviewed < PLAN_REVIEWS && reviewers.length > 0) {
          reviewed++;
          if (draft.replies) earlier += `\n\nThe architect's replies:\n${draft.replies}`;
          // The architect's thread waits for the reviews longer than its prompt cache lives. A keeper, one turn of that
          // thread, keeps the cache: each round of its command is a request, and the marker of the ended reviews ends it.
          // A timer of the run cannot do it: a sleep of the run starts again on every wake, and T3 loses a second
          // durable sleep while an agent step waits.
          // shortcut: the keeper's turn stays in the architect's context, since a step cannot continue a thread from an
          // earlier turn; once T3 can fork a thread there from a workflow, send the next session to the thread as it
          // was before the keeper.
          const marker = join(tmpdir(), `epic-${id}`, `plan-${n}-reviewed`);
          const keeper = agent.try(`plan-${n}-keeper`, {
            thread: planner,
            timeout: SESSION_TIMEOUT,
            brief:
              "(the workflow, not the owner) The reviews of your plan still run. Keep this turn open until they end, so " +
              "your prompt cache lives: run this one command in the foreground with a timeout of 300000 ms, and run it " +
              "again each time it prints `still`, until it prints `done`. Then reply with the one word: waiting.\n\n" +
              `node -e "const f=require('fs'),t=Date.now(),i=setInterval(()=>{if(f.existsSync('${marker}')){console.log('done');process.exit(0)}if(Date.now()-t>230000){console.log('still');process.exit(0)}},1000)"`,
          });
          const reviewing = Effect.all(
            reviewers.map((model, i) =>
              agent.try(`plan-${n}-review-${i + 1}`, {
                project: input.root,
                workspace: inRoot,
                model,
                title: `${headline} · plan review ${reviewed}.${i + 1}`,
                timeout: REVIEW_TIMEOUT,
                quiet: QUIET,
                returns: PlanReview,
                brief: fill(prompts["plan-review"], {
                  task,
                  repos: about(names),
                  digests: scouted,
                  plan: text,
                  root: places.root.path,
                  branch,
                  rounds,
                  topics,
                  timeout: SESSION_TIMEOUT,
                  review: reviewed,
                  reviews: PLAN_REVIEWS,
                  earlier,
                  quiet: QUIET,
                }),
              }),
            ),
            { concurrency: "unbounded" },
          );
          const ended = step(
            `plan-${n}-reviewed`,
            { returns: S.String },
            Effect.sync(() => (mkdirSync(join(tmpdir(), `epic-${id}`), { recursive: true }), writeFileSync(marker, ""), marker)),
          );
          const [reviews] = yield* Effect.all([Effect.tap(reviewing, () => ended), keeper], { concurrency: "unbounded" });
          const revise = reviews.flatMap((r, i) =>
            r.outcome === "done" && r.value.verdict === "revise" ? [`### Reviewer ${i + 1}\n${r.value.findings}`] : [],
          );
          if (revise.length > 0) {
            earlier = `Review ${reviewed}:\n\n${revise.join("\n\n")}`;
            said =
              `(the plan's reviewers, not the owner) Review ${reviewed} of ${PLAN_REVIEWS} of your plan found:\n\n${revise.join("\n\n")}\n\n` +
              "Take what holds; what you do not take goes into `replies`, one line each, with the reason.";
            continue;
          }
        }
        if (draft.question || input.approvePlan) {
          const answer = yield* owner(
            draft.question ? "Question of the architect" : "The plan of an epic",
            draft.question ? `${draft.question}\n\nThe plan so far:\n\n${text}` : text,
            [
              ...(draft.question ? [] : [{ value: "approve", description: "Run the plan as it is." }]),
              { value: "answer", description: "Your answer is the reason; the architect plans again with it.", requireReason: true },
              { value: "stop", description: "End the run." },
            ],
          );
          // A question withdrawn unanswered: an open question is the architect's to decide, a plan stands approved.
          const choice = Option.isSome(answer) ? answer.value.choice : draft.question ? "answer" : "approve";
          if (choice === "stop") return yield* end("the owner ended the run at the plan");
          if (choice === "answer") {
            said = Option.isSome(answer)
              ? `The owner answered: ${answer.value.reason}`
              : "The owner left it unanswered: decide it yourself and say what you chose.";
            continue;
          }
        }
        plan = draft;
        outline = text;
        log.push(`# The plan\n\n${text}`);
      }
      if (plan === null) return yield* end(`no plan after ${PLANS + PLAN_REVIEWS} sessions of the architect: ${said}`);

      const working = plan.repos.map((r) => r.repo);
      for (const repo of working)
        places[repo] ??= yield* step(`worktree-${repo}`, { returns: Place }, worktreeOf(repos[repo].path, branch, input.base, input.worktrees?.[repo]));
      const criteria = listed(plan.criteria);
      // The plan on GitHub: a comment on the epic's issue, and under it an issue in each repository with a task, blocked
      // by the issues of the repositories that serve it. A relation that GitHub refuses does not hold the work back.
      // When the root alone has a task, the epic's issue is that task's: the plan on it says all a sub-issue would.
      if (issue) {
        const alone = plan.repos.length === 1 && plan.repos[0].repo === "root";
        if (input.push !== false) yield* step.try("gh-status", { returns: S.String }, sign(input.root, issue, { status: "In progress" }));
        yield* step(
          "gh-plan",
          { returns: S.String },
          comment(input.root, issue, marker("epic", run.id, "plan"), `The plan of the epic \`${id}\`.\n\n${outline}`),
        );
        for (const r of alone ? [] : plan.repos) {
          tickets[r.repo] = yield* step(
            `gh-issue-${r.repo}`,
            { returns: S.String },
            subIssue(
              repos[r.repo].path,
              issue,
              marker("epic", run.id, r.repo),
              `${r.repo}: ${plan.title}`, // the repository first: a long title is cut at its end
              `${r.task}\n\n**Done when:** ${r.done}\n\n**Seams:**\n` +
                `${seamLines(plan.seams.filter((s) => s.provider === r.repo || s.consumers.includes(r.repo)))}\n\n` +
                `The part of \`${r.repo}\` in ${issue}, built by the epic \`${id}\` on the branch \`${branch}\`.`,
            ),
          );
          yield* step.try(`gh-sign-${r.repo}`, { returns: S.String }, sign(repos[r.repo].path, tickets[r.repo], { type: "Task", status: "In progress" }));
        }
        for (const repo of alone ? [] : working) {
          const serving = [...new Set(plan.seams.filter((s) => s.consumers.includes(repo) && s.provider !== repo).map((s) => tickets[s.provider]))];
          if (serving.length > 0)
            yield* step.try(`gh-blocked-${repo}`, { returns: S.Number }, blockedBy(repos[repo].path, tickets[repo], serving));
        }
      }
      const neighbours = (repo) =>
        (repo === "root" ? [] : [`- the root (what the repositories share): \`${places.root.path}\``])
          .concat(
            names
              .filter((name) => name !== repo && name !== "root")
              .map((name) => `- \`${name}\` (${repos[name].about}): \`${places[name]?.path ?? repos[name].path}\`${working.includes(name) ? "" : ", not part of this epic"}`),
          )
          .join("\n");

      const evidence = join(tmpdir(), `epic-${id}`);
      // The stack gets a bare environment, not the server's: what it starts would carry the server's secrets, where a
      // QA session that looks at a process finds them. A secret the system needs is the script's own to load.
      const env = {
        ...Object.fromEntries(STACK_ENV.filter((name) => name in process.env).map((name) => [name, process.env[name]])),
        EPIC_ID: id,
        EPIC_ROOT: places.root.path,
        EPIC_EVIDENCE: evidence,
        ...Object.fromEntries(
          names.map((name) => [`EPIC_REPO_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`, places[name]?.path ?? repos[name].path]),
        ),
      };
      const stack = (name, command) =>
        step(
          name,
          { returns: Ran },
          Effect.map(onStand({ cwd: places.root.path, env }, command), (r) => ({ code: r.code, tail: r.out.slice(-6000) })),
        );
      // Read in the root's worktree: the epic's branch may hold stack scripts that the root's checkout does not.
      const stackOf = (name) =>
        step(
          name,
          { returns: Stack },
          Effect.map(scriptsOf(places.root.path), (scripts) => {
            const command = (script) => scripts.find((s) => s.name === script)?.command ?? null;
            return { up: command("stack-up"), down: command("stack-down") };
          }),
        );

      // The rules as the plan left the root; each wave reads them again, after what a triage committed there.
      let rules = yield* step("rules", { returns: SystemRules }, rulesOf(places.root.path));
      const givenTo = (...names) => [...new Set(plan.repos.filter((r) => names.includes(r.repo)).flatMap((r) => r.rules))];
      const rulesFor = (...names) => rulesText(rules, givenTo(...names), places.root.path);

      // The seams, one after another: a repository may serve one and use another.
      yield* title(`seams · ${headline}`);
      const seams = [];
      for (const [i, seam] of plan.seams.entries()) {
        const side = (name, repo, role, extra) =>
          agent(`seam-${i + 1}-${name}`, {
            project: repos[repo].path,
            workspace: inRepo(repo),
            model: repos[repo].coder ?? input.seam ?? SEAM,
            title: `${headline} · seam ${i + 1} ${repo}`,
            timeout: SESSION_TIMEOUT,
            quiet: QUIET,
            returns: Side,
            brief: fill(prompts.seam, {
              task,
              criteria,
              repo,
              role,
              worktree: places[repo].path,
              branch,
              provider: seam.provider,
              consumers: seam.consumers.join(", "),
              need: seam.need,
              own: plan.repos.find((r) => r.repo === repo).task,
              neighbours: neighbours(repo),
              rules: rulesFor(repo),
              quiet: QUIET,
              review: "(none)",
              ...extra,
            }),
          });
        const first = yield* side("provider", seam.provider, "serves", {
          served: "(nothing yet: you go first)",
          gaps: "(none: this is the first pass)",
        });
        const served = (s) => `${s.summary}\n\nIts files, in the worktree of \`${seam.provider}\`:\n${s.files.map((f) => `- \`${f}\``).join("\n")}`;
        const used = yield* Effect.all(
          seam.consumers.map((repo) =>
            side(`consumer-${repo}`, repo, "uses", { served: served(first.value), gaps: "(none: you report them)" }),
          ),
          { concurrency: "unbounded" },
        );
        const gaps = used.flatMap((u, n) => u.value.gaps.map((gap) => `\`${seam.consumers[n]}\`: ${gap}`));
        const final =
          gaps.length === 0
            ? first.value
            : (yield* side("provider-again", seam.provider, "serves", { served: served(first.value), gaps: gaps.map((g) => `- ${g}`).join("\n") })).value;
        // One review of the seam as built, on both sides; a side it finds wanting fixes it, the serving side first.
        let built = final;
        const seamReviewer = input.seamReviewer === undefined ? SEAM_REVIEWER : input.seamReviewer;
        if (seamReviewer) {
          const sides = [seam.provider, ...seam.consumers];
          const checked = yield* agent.try(`seam-${i + 1}-review`, {
            project: repos[seam.provider].path,
            workspace: inRepo(seam.provider),
            model: seamReviewer,
            title: `${headline} · seam ${i + 1} review`,
            timeout: REVIEW_TIMEOUT,
            quiet: QUIET,
            returns: SeamReview,
            brief: fill(prompts["seam-review"], {
              task,
              criteria,
              provider: seam.provider,
              consumers: seam.consumers.join(", "),
              need: seam.need,
              sides: [
                `### \`${seam.provider}\` serves it, in \`${places[seam.provider].path}\`\n${served(final)}`,
                ...used.map(
                  (u, n) =>
                    `### \`${seam.consumers[n]}\` uses it, in \`${places[seam.consumers[n]].path}\`\n${u.value.summary}\n\n` +
                    `Its files:\n${u.value.files.map((f) => `- \`${f}\``).join("\n")}`,
                ),
              ].join("\n\n"),
              gaps: gaps.map((g) => `- ${g}`).join("\n") || "(none)",
              rules: rulesFor(...sides),
              quiet: QUIET,
            }),
          });
          const fixes = checked.outcome === "done" ? checked.value.fixes.filter((f) => sides.includes(f.repo)) : [];
          const fixesOf = (repo) => bullets(fixes.filter((f) => f.repo === repo).map((f) => f.fix));
          if (fixes.some((f) => f.repo === seam.provider))
            built = (yield* side("provider-review", seam.provider, "serves", {
              served: served(final),
              gaps: "(none: the review below is what is left)",
              review: fixesOf(seam.provider),
            })).value;
          yield* Effect.all(
            seam.consumers
              .filter((repo) => fixes.some((f) => f.repo === repo))
              .map((repo) =>
                side(`consumer-review-${repo}`, repo, "uses", {
                  served: served(built),
                  gaps: "(none: you report them)",
                  review: fixesOf(repo),
                }),
              ),
            { concurrency: "unbounded" },
          );
          log.push(
            `# The review of the seam ${i + 1}\n\n${checked.outcome === "done" ? `${checked.value.note}\n\n${bullets(fixes.map((f) => `\`${f.repo}\`: ${f.fix}`))}` : `(no review: ${checked.reason})`}`,
          );
        }
        seams.push({ ...seam, summary: built.summary, files: built.files, gaps });
      }
      const seamText = (repo) =>
        seams
          .filter((s) => s.provider === repo || s.consumers.includes(repo))
          .map(
            (s) =>
              `### \`${s.provider}\` serves ${s.consumers.map((c) => `\`${c}\``).join(", ")}\n${s.need}\n\nAs built: ${s.summary}\n\n` +
              `The files of the seam, in the worktree of \`${s.provider}\`:\n${s.files.map((f) => `- \`${f}\``).join("\n")}` +
              (s.gaps.length > 0 ? `\n\nWhat the users lacked at first, given to \`${s.provider}\` since:\n${s.gaps.map((g) => `- ${g}`).join("\n")}` : ""),
          )
          .join("\n\n") || "(none: this repository shares no interface in this epic)";
      if (seams.length > 0) log.push(`# The seams\n\n${working.map((repo) => `## Seen from \`${repo}\`\n\n${seamText(repo)}`).join("\n\n")}`);
      // A wave of loops, in parallel: `tasks` gives each repository its task, a follow-up to its last loop when it had one.
      const wave = (tag, tasks, rounds) =>
        Effect.gen(function* () {
          rules = yield* step(`rules-${tag}`, { returns: SystemRules }, rulesOf(places.root.path));
          // The title names the loops running: the runs of their repositories.
          const running = {};
          const shown = (repo) => (runId) => {
            running[repo] = runId;
            return title(`loops ${tag} · ${Object.entries(running).map(([r, id]) => `${r} ${id}`).join(", ")} · ${headline}`);
          };
          yield* Effect.all(
            Object.entries(tasks).map(([repo, task]) =>
              Effect.gen(function* () {
                const before = last[repo]?.runId;
                const ran = yield* child(`loop-${tag}-${repo}`, run.id, LOOP, `${run.id}/${tag}/${repo}`, {
                  project: repos[repo].path,
                  worktree: places[repo].path,
                  epic: { id, repo, rules: rulesFor(repo) },
                  task,
                  ...(before ? { continue: before } : { base: places[repo].base }),
                  ...(rounds ? { rounds } : {}),
                  ...(input.passScore ? { passScore: input.passScore } : {}),
                  ...(repos[repo].ci ? { ci: repos[repo].ci } : {}),
                  ...(repos[repo].coder ? { coder: repos[repo].coder } : {}),
                  ...(repos[repo].reviewer ? { reviewer: repos[repo].reviewer } : {}),
                  ...(tickets[repo] ?? issue ? { issue: tickets[repo] ?? issue } : {}),
                  ...(input.watcher ?? input.thread ? { watcher: input.watcher ?? input.thread } : {}),
                }, {
                  runId: run.id,
                  cwd: repos[repo].path,
                  issue: tickets[repo] ?? issue,
                  thread: input.watcher ?? input.thread,
                  where: `The repository \`${repo}\` works in ${places[repo].path}, on the branch ${branch}.`,
                }, shown(repo));
                const stored = yield* step(
                  `loop-${tag}-${repo}/result`,
                  { returns: S.NullOr(LoopResult) },
                  Effect.map(resultOf(ran.runId, LoopResult).get, (result) => (Option.isSome(result) ? result.value : null)),
                );
                // A loop that did not end in time (`child` cancelled it) cannot be gone on from: its repository keeps
                // the run before it, and the epic goes on without it.
                if (ran.outcome !== "timeout") last[repo] = { runId: ran.runId };
                last[repo] = { ...last[repo], result: stored, outcome: ran.outcome };
              }),
            ),
            { concurrency: "unbounded" },
          );
          const lines = Object.keys(tasks).map((repo) => {
            const { result, outcome, runId } = last[repo];
            return `## \`${repo}\`: ${result ? `${result.disposition} (${result.outcome})` : `the run ${runId ?? ""} ${outcome} with no result`}\n${result?.summary ?? ""}`;
          });
          log.push(`# The loops of ${tag}\n\n${lines.join("\n\n")}`);
          return Object.keys(tasks).filter((repo) => !["passed", "accepted"].includes(last[repo].result?.disposition));
        });
      // Loops that did not pass: the owner says whether the epic goes on without them.
      const settle = (tag, failed) =>
        Effect.gen(function* () {
          let open = failed;
          for (let n = 1; open.length > 0; n++) {
            const answer = yield* owner(
              "Loops of an epic did not pass",
              `${open.map((repo) => `\`${repo}\`: ${last[repo].result?.outcome ?? last[repo].outcome}`).join("\n")}\n\n` +
                open.map((repo) => last[repo].result?.summary ?? "").join("\n\n"),
              [
                { value: "more", description: "More rounds for them; a reason goes to their coders as your follow-up." },
                { value: "go on", description: "Go on with the epic as they are." },
                { value: "stop", description: "End the run. The branches keep the work." },
              ],
            );
            const choice = Option.isSome(answer) ? answer.value.choice : "go on";
            if (choice === "stop") return false;
            if (choice === "go on") return true;
            const reason = answer.value.reason?.trim();
            open = yield* wave(
              `${tag}-more-${n}`,
              Object.fromEntries(open.filter((repo) => last[repo].runId).map((repo) => [repo, reason || undefined])),
            );
          }
          return true;
        });
      // The board of requests, settled: the loops that owe an answer first, then those with an answer to act on.
      const reconcile = (tag) =>
        Effect.gen(function* () {
          for (let k = 1; k <= RECONCILES; k++) {
            const owed = yield* step(`board-${tag}-${k}-asked`, { returns: Board }, board(id));
            const owing = working.filter((repo) => unanswered(owed, repo).length > 0);
            if (owing.length > 0)
              yield* wave(
                `${tag}-requests-${k}`,
                Object.fromEntries(
                  owing.map((repo) => [
                    repo,
                    `Other repositories of the epic wait for this repository's answer to their requests, listed each ` +
                      `round under "The epic": build each or refuse it with the reason, and answer it.`,
                  ]),
                ),
                FOLLOW_ROUNDS,
              );
            const given = yield* step(`board-${tag}-${k}-answered`, { returns: Board }, board(id));
            const acting = working.filter((repo) => unseen(given, repo).length > 0);
            if (acting.length > 0)
              yield* wave(
                `${tag}-answers-${k}`,
                Object.fromEntries(
                  acting.map((repo) => [
                    repo,
                    `Other repositories answered this repository's requests, listed each round under "The epic": ` +
                      `build on what each \`done\` gives, and do without what was \`refused\`.`,
                  ]),
                ),
                FOLLOW_ROUNDS,
              );
            if (owing.length === 0 && acting.length === 0) return;
          }
        });

      const failed = yield* wave(
        "build",
        Object.fromEntries(
          plan.repos.map((r) => [
            r.repo,
            fill(prompts["repo-task"], {
              title: plan.title,
              task,
              criteria,
              repo: r.repo,
              own: r.task,
              done: r.done,
              seams: seamText(r.repo),
              neighbours: neighbours(r.repo),
            }),
          ]),
        ),
        input.rounds,
      );
      if (!(yield* settle("build", failed))) return yield* end("the owner ended the run after the loops");
      yield* reconcile("build");

      const stray = (yield* step("board-end", { returns: Board }, board(id))).filter((q) => !q.answer);
      if (stray.length > 0)
        log.push(`# Requests left without an answer\n\n${stray.map((q) => `- \`${q.from}\` to \`${q.to}\`: ${q.need} (${q.why})`).join("\n")}`);

      const { up, down } = yield* stackOf("stack");
      if (up === null) {
        const open = working.filter((repo) => !["passed", "accepted"].includes(last[repo].result?.disposition));
        return yield* finish(
          open.length === 0 ? "passed" : "failed",
          open.length === 0
            ? "the loops passed; no QA: the root's t3.json has no script named stack-up"
            : `the loops of ${open.join(", ")} did not pass; no QA: the root's t3.json has no script named stack-up`,
        );
      }
      stand = { cwd: places.root.path, env, up, down };
      // Kept for `onEnd`: a run cancelled while the stand may be up stops it.
      yield* step("stand", { returns: S.Void }, Effect.asVoid(standOf(run.id).set(stand)));

      // `turn` names the steps, `cycle` counts the runs of QA: a start that fails goes to a triage and its fixes like a
      // failed run of QA, and takes none, STARTS times at most.
      for (let turn = 1, cycle = 1, starts = 0; cycle <= cycles; turn++) {
        yield* title(`QA ${cycle}/${cycles} · ${headline}`);
        cause = "";
        const started = yield* stack(`stack-up-${turn}`, up);
        const counted = started.code === 0 || ++starts > STARTS;
        let found = `The stack did not start: \`${up}\` exited ${started.code}. The end of its output:\n${started.tail}`;
        if (started.code === 0) {
          const judged = yield* agent.try(`qa-${cycle}`, {
            project: input.root,
            workspace: inRoot,
            model: input.qa ?? QA,
            title: `${headline} · QA ${cycle}`,
            timeout: SESSION_TIMEOUT,
            quiet: QUIET,
            returns: Verdict,
            brief: fill(prompts.qa, { task, criteria, stack: started.tail, evidence: join(evidence, `qa-${cycle}`), quiet: QUIET }),
          });
          if (judged.outcome === "done") {
            const v = judged.value;
            found = `QA ${cycle}: ${v.verdict}\n\n${v.criteria.map((c) => `- ${c.state}: ${c.criterion} (${c.evidence})`).join("\n")}\n\n${v.report}`;
            verdict = found;
            if (v.verdict === "pass") {
              if (down) yield* stack(`stack-down-${turn}`, down);
              log.push(`# ${found}`);
              return yield* finish("passed", `QA passed in its run ${cycle}`);
            }
          } else found = `QA ${cycle} gave no verdict: ${judged.reason}`;
        }
        verdict = found;
        log.push(`# ${found}`);
        // Something went wrong: the stack stays up and goes to the architect, who finds the cause on it. Also after the
        // last run of QA, where no fix follows: the run then ends with causes and the fixes to make, not with what a
        // user saw alone.
        const final = counted && cycle === cycles;
        const sorted = yield* agent.try(`triage-${turn}`, {
          project: input.root,
          workspace: inRoot,
          model: architect,
          title: `${headline} · triage ${turn}`,
          timeout: SESSION_TIMEOUT,
          quiet: QUIET,
          returns: Triage,
          brief: fill(prompts.triage, {
            task,
            criteria,
            found,
            stack: started.tail,
            evidence: join(evidence, `qa-${cycle}`),
            next: final
              ? "This was the last run of QA of this epic: no loop runs your waves. They go, with your note, to the owner " +
                "and to whoever goes on with the work, who start from what you found instead of from what a user saw."
              : "The loops run your waves next, and then QA reports again on a new start of the system.",
            log: log.join("\n\n"),
            repos: working.map((repo) => `- \`${repo}\` (${repos[repo].about}): \`${places[repo].path}\``).join("\n"),
            quiet: QUIET,
          }),
        });
        if (down) yield* stack(`stack-down-${turn}`, down);
        const triage = sorted.outcome === "done" ? sorted.value : { waves: [], note: `(no triage: ${sorted.reason})` };
        const named = triage.waves
          .map((tasks) => tasks.filter((t) => working.includes(t.repo) && last[t.repo]?.runId))
          .filter((tasks) => tasks.length > 0);
        cause = triage.note;
        log.push(`# The triage of QA ${cycle}\n\n${triage.note}`);
        if (final) {
          if (named.length > 0) {
            cause += `\n\n${fixLines(named)}`;
            log.push(`# The fixes the triage names, not run: no run of QA is left\n\n${fixLines(named)}`);
          }
          break;
        }
        // Nothing a repository could fix: another run of QA would find the same.
        if (named.length === 0)
          return yield* finish(
            "failed",
            `${started.code === 0 ? `QA did not pass in its run ${cycle}` : "the system did not start"}, and the triage names no fix for a repository`,
          );
        for (const [w, tasks] of named.entries())
          yield* wave(`fix-${turn}-${w + 1}`, Object.fromEntries(tasks.map((t) => [t.repo, t.task])), FOLLOW_ROUNDS);
        yield* reconcile(`fix-${turn}`);
        if (counted) cycle++;
      }
      return yield* finish("failed", `QA did not pass in ${cycles} runs`);
    }),
);
