// review-loop: one task through rounds of a coder, the project's full CI and a reviewer, until a review passes.
//
//   coder -> full CI -> reviewer -> gate, and again; each round is a new session of each agent.
//
// - The coder runs only the tests of what it changes; the full CI is a step of the workflow, between the sessions.
//   Its whole output is kept in a file: a session reads there what a test did, and waits for no run whose output it
//   would only read. A run that outlives its prompt cache and that the CI does not make it names in `checks`: the
//   workflow makes it after the CI, and the reviewer and the next coder get its output with the CI's. What the
//   workflow failed to give a session it reports as `process`, which goes up with the summary to whoever plans the
//   next work.
// - Time is a budget the project sets in its environment: CI_BUDGET_SECONDS for the full CI, TEST_BUDGET_SECONDS for
//   one test. The CI is stopped at its budget and is then red; the sessions are told both.
// - Red CI goes straight back to a coder, CI_RETURNS times in a row at most; then a reviewer looks at it.
// - What the CI fixes in the files by itself (a formatter) the workflow commits, and runs the CI again on it.
// - A question stops the run for the owner only when the work cannot go on: a coder that is `blocked`. The answer
//   starts a new coder round. A reviewer asks nothing. What waits for the owner without stopping the work (a choice
//   an agent made, a step by hand that the published work needs) is listed "For the owner", for the summary.
// - A session gets the task, every answer of the owner and the FAQ of the repository: the traps that sessions of
//   several runs reported, each on its own (lib/faq.mjs). Of the reports and reviews a coder gets the last review, a
//   reviewer that review and the report of its round's coder: the work is in git, what is left of it in the last
//   review. A coder reports its traps in `til`; a judge sorts them at the start of the next run on the repository,
//   and no session is shown a report.
// - The run works where `thread`, the thread that starts it, works: in its worktree, or else in the project's checkout,
//   on the branch checked out there, from a clean tree. It makes no worktree or branch of its own and pushes nothing.
// - At the end a summarizer turns the task, the reports, the reviews and the owner's answers into one summary of the
//   whole task, which `thread` gets.
// - When the score stalls (no gain of MIN_GAIN over the best before in PATIENCE reviews), the owner decides: accept
//   the work as it is, more rounds, or stop. Rounds that find a new edge case each time cost tokens and change nothing.
// - `continue` names an ended run: the new run takes over its task, reports, reviews, scores, answers and base, and
//   numbers its rounds after them. A `task` given with it is the owner's follow-up to that task. A run keeps what a
//   continuing run takes over in T3's store: `t3 workflow show` gives a step's result cut to 8000 characters.
// - As a repository's part of an epic (`epic`, see epic.mjs) it works in `worktree`, shows each round the requests the
//   repositories of the epic have of each other (lib/requests.mjs), keeps what its coder asks and answers, and does not
//   pass while a neighbour's request has no answer. It signals its end to `parent` and leaves its result in the store.
// - A session that dies is started again, told why (lib/persist.mjs); a reviewer's on the coder's model, since a
//   provider that refused the content refuses it again. A second death is told on `issue` and to `watcher` (else
//   `thread`), and the run waits for the owner's word; so at once does a session that T3 refuses to start, its brief
//   too large.
//
// The prompts are in review-loop/, read at the start of each run. The agents run with the project's runtime mode: one
// that waits for approvals makes a session wait for the owner.
//
//   t3 workflow start review-loop --key <unique> --input '{"project":"/abs/repo","thread":"<id>","task":"..."}'
import { mkdir, readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Pending, Sorted, Til, pending, saveTil, turn } from "./lib/faq.mjs";
import { Answers, Board, Requests, board, boardText, declare, markSeen, unanswered } from "./lib/requests.mjs";
import { comment, marker, question } from "./lib/github.mjs";
import { persist } from "./lib/persist.mjs";
import { LoopResult, Parent, Tree, bullets, exec, fill, git, resultOf, signalParent, tree } from "./lib/shell.mjs";

const { workflow, step, agent, ask, stop, title, subject } = T3;
const S = Schema;

// A provider instance of T3's settings: its plugins, environment and launch arguments are the agent's.
const Model = S.Struct({
  instanceId: S.String,
  model: S.String,
  options: S.optional(S.Array(S.Struct({ id: S.String, value: S.Union([S.String, S.Boolean]) }))),
});
const CODER = { instanceId: "claude-coder", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
const REVIEWER = { instanceId: "codex-coder", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "high" }] };
const SUMMARIZER = { instanceId: "codex-coder", model: "gpt-6.1-terra", options: [{ id: "reasoningEffort", value: "high" }] };

const CODER_TIMEOUT = "2 hours";
const REVIEWER_TIMEOUT = "1 hour";
const SUMMARY_TIMEOUT = "20 minutes";
const CHECK_SECONDS = 60 * 60; // a run a session asked for
// The budgets of time of a project: variables of its environment, each with the seconds a project that sets none gets.
const BUDGETS = { ci: ["CI_BUDGET_SECONDS", 300], test: ["TEST_BUDGET_SECONDS", 20] };
// How long a session may stay silent between turns (it waits for its background work) before it is asked for its result.
const QUIET = "30 minutes";
const CI_RETURNS = 3; // red CI runs in a row that go back to a coder without a review
const CI_FIXES = "style: apply the fixes of the full CI"; // the commit of what the CI changed in the files
// What a session is shown of the CI's log: the lines that name a result or an error, and its end. The file holds the rest.
const CI_FOUND = 40;
const RESULT_LINE = /test result|\b(passed|failed|FAILED|FAIL|panicked)\b|\berror(\[\w+\])?:|\bError:/;
// shortcut: picked by words, so a runner that words its results otherwise shows only in the end of the log; let the
// project name the pattern once one does.
const found = (text) =>
  text
    .split("\n")
    .filter((line) => RESULT_LINE.test(line) && !/\bok$/.test(line.trim()))
    .slice(-CI_FOUND)
    .map((line) => line.slice(0, 300))
    .join("\n");
const minutes = (seconds) => (seconds < 90 ? `${seconds} seconds` : `${Math.round(seconds / 60)} minutes`);
// A command in a folder, both streams to one file as they come, so a result stands next to what led to it. `timeout`
// stops it after `seconds` with every process of its group, so a suite cut short leaves no test running.
const logged = (command, log, cwd, seconds) =>
  Effect.gen(function* () {
    const began = Date.now();
    const args = ["--kill-after=10", String(seconds), "sh", "-c", `{ ${command}\n} > "$0" 2>&1`, log];
    const { code } = yield* exec("timeout", args, cwd, (seconds + 30) * 1000);
    return { code, seconds: Math.round((Date.now() - began) / 1000) };
  });
// The budgets of a project where the run works, as mise gives its environment there (`[env]` of its mise.toml).
const Budgets = S.Struct({ ci: S.Number, test: S.Number });
const budgetsOf = (cwd) =>
  Effect.map(exec("mise", ["env", "--json"], cwd), ({ code, stdout }) => {
    const env = code === 0 ? JSON.parse(stdout) : {};
    return Object.fromEntries(Object.entries(BUDGETS).map(([key, [name, seconds]]) => [key, Number(env[name]) > 0 ? Number(env[name]) : seconds]));
  });
// What a session is shown of such a file. Its end is enough for that; the file may be of any size.
const shown = (log, cwd, end) =>
  Effect.map(exec("tail", ["-c", String(8 << 20), log], cwd), ({ stdout }) => ({ found: found(stdout), tail: stdout.slice(-end) }));
// A run a session asks the workflow to make after it: one that outlives the session's prompt cache.
const CHECKS = 3; // the runs of one round
const Check = S.Struct({ command: S.String, why: S.String });
const Checked = S.Struct({
  command: S.String,
  why: S.String,
  by: S.String, // who asked for it
  code: S.Number,
  seconds: S.Number,
  log: S.String,
  found: S.String,
  tail: S.String,
});
// The score stalls when the best of the last PATIENCE reviews of this run is under the best before them plus MIN_GAIN:
// a score that wobbles at one level (8.7, 8.9, 8.8) is no progress.
const PATIENCE = 3;
const MIN_GAIN = 0.3;
// `since`: the reviews up to it are only the measure; the last PATIENCE must all come after it.
const stalled = (scores, since) =>
  scores.length - since >= PATIENCE &&
  scores.length > PATIENCE &&
  Math.max(...scores.slice(-PATIENCE)) < Math.max(...scores.slice(0, -PATIENCE)) + MIN_GAIN;

const Payload = S.Struct({
  project: S.String, // the root checkout of a repository registered as a T3 project
  thread: S.optional(S.String), // the thread that starts the run: the run works in its place and reports to it
  worktree: S.optional(S.String), // the folder the run works in, instead of the place of `thread`
  // the epic and the repository this run is its part for; `rules`: the rules of the system it works under, as the epic gives them
  epic: S.optional(S.Struct({ id: S.String, repo: S.String, rules: S.optional(S.String) })),
  parent: S.optional(Parent), // the run that waits for the end of this one
  issue: S.optional(S.String), // the issue of this work on GitHub: told when the run cannot go on by itself
  watcher: S.optional(S.String), // the thread that watches the run from above (an epic's): told likewise, instead of `thread`
  task: S.optional(S.String), // the task; with `continue`, the owner's follow-up to the task of that run
  continue: S.optional(S.String), // an ended run of review-loop to go on from
  ci: S.optional(S.String), // the full CI, `sh -c` where the run works; default: the script named `ci` of t3.json
  base: S.optional(S.String), // the commit the work is reviewed from; default: HEAD at the start, or the base of `continue`
  passScore: S.optional(S.Number), // default 9
  rounds: S.optional(S.Number), // default 10
  coder: S.optional(Model),
  reviewer: S.optional(Model),
  summarizer: S.optional(Model),
});

const CoderResult = S.Struct({
  status: S.Literals(["done", "partial", "blocked"]),
  report: S.String,
  question: S.optional(S.String),
  til: Til, // the traps it fell into
  process: S.optional(S.Array(S.String)), // what the workflow failed to give the session
  checks: S.optional(S.Array(Check)), // runs for the workflow to make after the session, after the CI
  requests: S.optional(Requests), // in an epic: everything it still needs from the other repositories
  answers: S.optional(Answers), // in an epic: its answers to their requests
});
const ReviewResult = S.Struct({
  score: S.Number,
  verdict: S.Literals(["complete", "continue"]),
  review: S.String,
  process: S.optional(S.Array(S.String)), // what the workflow failed to give the session
  checks: S.optional(S.Array(Check)), // runs for the workflow to make after the next coder, after the CI
});
// `fixed`: the workflow committed what the first run of the CI changed, and this is the run after it. `log`: the file
// with its whole output; `found`: the lines of it that name a result or an error.
const Ci = S.Struct({
  code: S.Number,
  seconds: S.Number,
  log: S.String,
  found: S.String,
  tail: S.String,
  head: S.String,
  dirty: S.Number,
  fixed: S.optional(S.Boolean),
});
// `worktree` is the folder the run works in: the thread's worktree or the project's checkout.
const Setup = S.Struct({ base: S.String, branch: S.String, worktree: S.String });
const Prompts = S.Struct({ coder: S.String, reviewer: S.String, summary: S.String, epic: S.String, faq: S.String });
// What a run keeps in the store for a run that continues it.
const keptFields = {
  task: S.String,
  base: S.String,
  history: S.Array(S.String),
  answers: S.Array(S.String),
  scores: S.Array(S.Number), // the scores of its reviews and of the runs it continued, oldest first
  round: S.Number, // the last round it reached
};
const Kept = S.Struct(keptFields);
const keptKey = (runId) => `review-loop/runs/${runId}`;
// What a run takes over from the run it continues.
const Inherited = S.Struct({
  ...keptFields,
  ended: S.String, // how that run ended
  task: S.NullOr(S.String), // null when the run kept no whole task
});

// The project's own CI: the script named `ci` of its t3.json, which T3 also shows among the project's actions.
// shortcut: t3.json is read as strict JSON, T3 itself accepts comments in it; parse it leniently once a project has them.
const ciOfProject = (project) =>
  Effect.tryPromise({
    try: async () => {
      const scripts = JSON.parse(await readFile(join(project, "t3.json"), "utf8")).scripts ?? [];
      const ci = scripts.find((script) => script.name === "ci");
      if (!ci) throw new Error("its t3.json has no script named ci");
      return ci.command;
    },
    catch: (cause) =>
      new Error(
        `No CI command for ${project} (${cause.message}). Add {"scripts":[{"name":"ci","command":"<the full CI>"}]} ` +
          `to t3.json at the root of the repository, or pass "ci" in the input.`,
      ),
  });

// What a session says the workflow failed to give it stays in the history, for the summary.
const lacked = (process) => (process?.length ? `\nThe process lacked:\n${bullets(process)}` : "");
// A question the run did not stop for stays in the history, for the reviewer and the summary.
const coderEntry = (round, c) =>
  `### Round ${round}, coder: ${c.status}\n${c.report}` +
  (c.question && c.status !== "blocked" ? `\nFor the owner: ${c.question}` : "") +
  lacked(c.process);
const deadCoderEntry = (round, reason) => `### Round ${round}, coder: the session ended without a report (${reason})`;
const reviewEntry = (round, r) => `### Round ${round}, review: ${r.score}/10, ${r.verdict}\n${r.review}` + lacked(r.process);
// What a session is shown of the history: the last entry of each of `kinds` (`coder`, `review`), oldest first.
export const lastOf = (history, kinds) =>
  kinds
    .map((kind) => history.findLastIndex((entry) => new RegExp(`^### Round \\d+, ${kind}:`).test(entry)))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)
    .map((i) => history[i])
    .join("\n\n") || "(none yet)";

// `t3 workflow show` cuts a result longer than this to a string that ends in an ellipsis.
const SHOWN = 8000;
const cut = (result) => typeof result === "string" && result.length > SHOWN && result.endsWith("…");

// An ended run of review-loop: what a run that continues it takes over. A run of version 5 or later kept it in the
// store; an older one is read back from what `t3 workflow show` gives of its steps, where a cut result is lost.
const inherit = (runId) =>
  Effect.gen(function* () {
    const shown = yield* exec("t3", ["workflow", "show", runId, "--json"], homedir());
    if (shown.code !== 0) return yield* Effect.fail(new Error(`t3 workflow show ${runId}: ${shown.out.trim()}`));
    const { run, steps } = JSON.parse(shown.stdout);
    if (run.workflow !== "review-loop") return yield* Effect.fail(new Error(`run ${runId} is a run of ${run.workflow}`));
    // A run writes its result before its `onEnd` signals the parent, and shows as ended only after that.
    const result = yield* resultOf(runId, LoopResult).get;
    if (Option.isNone(result) && !["completed", "stopped", "cancelled", "skipped"].includes(run.status))
      return yield* Effect.fail(new Error(`run ${runId} is ${run.status}: continue it once it has ended`));
    const ended = Option.isSome(result) ? result.value.outcome : (run.detail ?? run.status);
    const kept = yield* T3.store.entry(keptKey(runId), Kept).get;
    if (Option.isSome(kept)) return { ...kept.value, ended };

    const done = Object.fromEntries(steps.filter((s) => s.status === "completed").map((s) => [s.name, s.result]));
    // A step.try's journal holds `{ outcome, value }`; `setup` was a plain step before version 4.
    const setup = done.setup?.outcome ? done.setup.value : done.setup;
    if (!setup) return yield* Effect.fail(new Error(`run ${runId} ended before it started its rounds`));
    const lost = cut(done.inherit);
    const before = (lost ? null : done.inherit?.value) ?? { history: [], answers: [], scores: [], round: 0 };
    const history = lost ? ["### The rounds of the runs it continued: lost, cut in the journal"] : [...before.history];
    const answers = [...before.answers];
    const scores = [...(before.scores ?? [])];
    let round = before.round;
    for (const s of steps) {
      const coder = /^coder-(\d+)(-again(-\d+)?)?$/.exec(s.name);
      const reviewer = /^reviewer-(\d+)(-again(-\d+)?)?$/.exec(s.name);
      const gone = (who) => `### Round ${(coder ?? reviewer)[1]}, ${who}: lost, cut in the journal`;
      if (coder) {
        round = Math.max(round, Number(coder[1]));
        if (s.status === "completed") history.push(cut(s.result) ? gone("coder") : coderEntry(coder[1], s.result));
        else if (s.status === "failed") history.push(deadCoderEntry(coder[1], s.detail));
      } else if (reviewer && s.status === "completed") {
        if (cut(s.result)) history.push(gone("review"));
        else {
          history.push(reviewEntry(reviewer[1], s.result));
          scores.push(s.result.score);
        }
      } else if (s.name.startsWith("answer-") && s.status === "completed" && !cut(s.result)) answers.push(s.result);
    }
    const task = typeof done.task === "string" && !cut(done.task) ? done.task : null;
    return { ended, task, base: setup.base, history, answers, scores, round };
  });

export default workflow(
  "review-loop",
  {
    version: 17,
    payload: Payload,
    asks: { owner: "Question of a review loop" },
    // A loop of an epic is told by its epic. One of its own that is cancelled says so on its issue and to its thread.
    onEnd: (input, end) =>
      Effect.gen(function* () {
        yield* signalParent(input.parent, end);
        if (end.outcome !== "cancelled" || input.parent) return;
        const text = `## The review loop \`${end.id}\` was cancelled\n\n${end.reason ?? "No reason was given."}\n\nIts work stays where it was made, as its last round left it.`;
        if (input.issue) yield* comment(input.project, input.issue, marker("review-loop", end.id, "cancelled"), text);
        // Last: a send that fails fails the `onEnd`, which T3 shows, and its next try sends only this again.
        if (input.thread) {
          const sent = yield* exec("t3", ["thread", "send", input.thread, `${text}\n\nGive the owner this, in the language you speak with them; do nothing else.`], homedir());
          if (sent.code !== 0) return yield* Effect.fail(`the thread ${input.thread} was not told: ${sent.out.trim()}`);
        }
      }),
  },
  (input, run) =>
    Effect.gen(function* () {
      const passScore = input.passScore ?? 9;
      const rounds = input.rounds ?? 10;
      const prompts = yield* step(
        "prompts",
        { returns: Prompts },
        Effect.promise(async () => {
          const read = (name) => readFile(new URL(`./review-loop/${name}.md`, import.meta.url), "utf8");
          return {
            coder: await read("coder"),
            reviewer: await read("reviewer"),
            summary: await read("summary"),
            epic: await read("epic"),
            faq: await read("faq"),
          };
        }),
      );

      // What the sessions are told. All of it is rebuilt on a replay from the stored results of the steps.
      const history = []; // the reports of the coders and the reviews, oldest first
      const answers = []; // every answer of the owner
      const scores = []; // the score of every review, those of the runs it continues first
      let reached = 0; // the last round reached
      let setupDone = null; // the place of the run, once it is set up
      let lastCi = "(the full CI did not run)"; // the last result of the full CI, for the summary
      let task = input.task ?? "";
      let headline = "(no task)";

      if (input.thread) yield* subject({ threadId: input.thread });

      // The agents work in the thread's place: its worktree, or the project's checkout.
      const workspaceOf = (setup) =>
        setup.worktree === input.project
          ? { type: "root" }
          : {
              type: "existing_worktree",
              worktreePath: setup.worktree,
              ...(setup.branch === "HEAD" ? {} : { branch: setup.branch }),
            };
      // What a run that continues this one takes over, kept at the start of each round and at the end.
      const keep = (name) =>
        step(
          `keep-${name}`,
          { returns: S.Number },
          Effect.map(
            T3.store.entry(keptKey(run.id), Kept).set({ task, base: setupDone.base, history, answers, scores, round: reached }),
            () => reached,
          ),
        );
      // The end of every run: a summary of the whole task, for `thread` and the run's result.
      const finish = (outcome, setup, disposition = "stopped", score = null) =>
        Effect.gen(function* () {
          let summary = null;
          let where = "";
          let head = null;
          if (setup) {
            yield* keep("end");
            const at = yield* step("end-tree", { returns: Tree }, tree(setup.worktree));
            head = at.head;
            where = ` The work is in ${setup.worktree}, on ${setup.branch}, at ${at.head}.`;
            const summed = yield* agent.try("summary", {
              project: input.project,
              workspace: workspaceOf(setup),
              model: input.summarizer ?? SUMMARIZER,
              title: `${headline} · summary`,
              timeout: SUMMARY_TIMEOUT,
              brief: fill(prompts.summary, {
                outcome,
                ...setup,
                head: at.head,
                task,
                answers: answers.join("\n\n") || "(none)",
                history: history.join("\n\n") || "(none)",
                ci: lastCi,
              }),
            });
            summary = summed.outcome === "done" ? summed.value : `(no summary: ${summed.reason})`;
          }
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
                  `The review-loop run ${run.id} (${headline}) has ended: ${outcome}.${where}\n\n` +
                    `${summary ?? ""}\n\nGive the owner this summary, in the language you speak with them; do nothing else.`,
                ]),
                (r) => r.code,
              ),
            );
          yield* step(
            "result",
            { returns: S.Void },
            Effect.asVoid(
              resultOf(run.id, LoopResult).set({
                disposition,
                outcome,
                worktree: setup?.worktree ?? null,
                branch: setup?.branch ?? null,
                head,
                score,
                summary,
              }),
            ),
          );
          return summary;
        });
      const end = (reason, setup) =>
        Effect.flatMap(finish(reason, setup), () =>
          stop(setup ? `${reason}; the work is in ${setup.worktree}, on ${setup.branch}` : reason),
        );

      let inherited = null;
      // In an epic a follow-up comes from the epic: its triage, its board, or the owner through it.
      const whose = input.epic ? "epic's" : "owner's";
      if (input.continue) {
        const read = yield* step.try("inherit", { returns: Inherited }, inherit(input.continue));
        if (read.outcome === "failed") return yield* end(`could not continue ${input.continue}: ${read.reason}`);
        inherited = read.value;
        history.push(...inherited.history);
        answers.push(...inherited.answers);
        scores.push(...inherited.scores);
        reached = inherited.round;
        if (inherited.task !== null) task = input.task ? `${inherited.task}\n\n## The ${whose} follow-up\n\n${input.task}` : inherited.task;
      }
      if (!task.trim())
        return yield* end(
          inherited ? `run ${input.continue} kept no task: give the whole task as "task"` : `the input has no "task"`,
        );
      headline = task.trim().split("\n")[0].slice(0, 70);
      // The next run that continues this one reads it here.
      yield* step("task", { returns: S.String }, Effect.succeed(task));

      const ciCommand = input.ci
        ? { outcome: "done", value: input.ci }
        : yield* step.try("ci-command", { returns: S.String }, ciOfProject(input.project));
      if (ciCommand.outcome === "failed") return yield* end(ciCommand.reason);
      const ci = ciCommand.value;

      const placed = yield* step.try(
        "setup",
        { returns: Setup },
        Effect.gen(function* () {
          let worktree = input.worktree ?? input.project;
          if (!input.worktree && input.thread) {
            const shown = yield* exec("t3", ["thread", "show", input.thread, "--json"], homedir());
            if (shown.code !== 0)
              return yield* Effect.fail(new Error(`t3 thread show ${input.thread}: ${shown.out.trim()}`));
            worktree = JSON.parse(shown.stdout).thread.worktreePath ?? input.project;
          }
          // The coders commit everything in the tree: the owner's uncommitted work stays out of their commits. An
          // epic's worktree holds only the epic's own work, which the first coder takes over.
          const { dirty } = yield* tree(worktree);
          if (dirty > 0 && !input.epic)
            return yield* Effect.fail(new Error(`${worktree} has ${dirty} uncommitted paths: commit or stash them first`));
          const branch = yield* git(worktree, "rev-parse", "--abbrev-ref", "HEAD");
          const base =
            input.base || !inherited
              ? yield* git(worktree, "rev-parse", "--verify", `${input.base ?? "HEAD"}^{commit}`)
              : inherited.base;
          return { base, branch, worktree };
        }),
      );
      if (placed.outcome === "failed") return yield* end(placed.reason);
      const setup = placed.value;
      setupDone = setup;
      const budgets = yield* step("budgets", { returns: Budgets }, budgetsOf(setup.worktree));
      const limits =
        `\n\n## The limits of time\n\nOne test: ${minutes(budgets.test)} (\`${BUDGETS.test[0]}\`). The full CI: ` +
        `${minutes(budgets.ci)} (\`${BUDGETS.ci[0]}\`): the workflow stops it there, and it is then red.`;

      const workspace = workspaceOf(setup);
      // The traps of the repository (lib/faq.mjs): a judge sorts what the sessions of earlier runs reported, and the
      // clock turns once for this run. Reports the judge did not sort wait for the next run.
      const taken = yield* step("til", { returns: Pending }, pending(input.project));
      const sorted =
        taken.reports.length === 0
          ? null
          : yield* agent.try("faq-judge", {
              project: input.project,
              workspace,
              model: input.summarizer ?? SUMMARIZER,
              title: `${headline} · traps`,
              timeout: SUMMARY_TIMEOUT,
              returns: Sorted,
              brief: fill(prompts.faq, {
                reports: taken.reports.map((r, i) => `${i + 1}. ${r.fact}`).join("\n"),
                facts: taken.facts.map((f) => `${f.id}. ${f.text}`).join("\n") || "(none yet)",
              }),
            });
      const faq = yield* step(
        "faq",
        { returns: S.Array(S.String) },
        turn(input.project, taken, sorted?.outcome === "done" ? sorted.value : null),
      );
      // Added here and not named in the prompts: a run of an older definition reads the same prompt files.
      const faqSection =
        "\n\n## What trips sessions here\n\nTraps of this repository and its tools that sessions of several runs fell " +
        "into, each on its own. A line leaves the list after a while and returns when a session falls into it again." +
        `\n\n<faq>\n${bullets(faq) || "(none yet)"}\n</faq>`;
      const session = (name, role, model, timeout, returns, brief) =>
        agent.try(name, {
          project: input.project,
          workspace,
          model,
          title: `${headline} · ${role}`,
          timeout,
          quiet: QUIET,
          returns,
          brief,
        });
      // Who is told when a session died twice, and what they look at.
      const stuckOf = (who) => ({
        runId: run.id,
        who,
        cwd: setup.worktree,
        issue: input.issue,
        thread: input.watcher ?? input.thread,
        where: `The work is in ${setup.worktree}, on ${setup.branch}: \`git diff ${setup.base}..HEAD\` there.`,
      });
      // A question that stops the loop, put on its issue too: GitHub tells the owner of it.
      const asking = (name, spec) =>
        Effect.gen(function* () {
          if (input.issue) yield* step.try(`gh-${name}`, { returns: S.String }, question(setup.worktree, input.issue, run.id, name, spec));
          return yield* ask(name, spec);
        });
      const askOwner = (name, who, text) =>
        asking(name, {
          title: `Question of ${who} · ${headline}`, // the question itself is the data, shown whole
          kind: "owner",
          data: { question: text },
          choices: [
            { value: "answer", description: "Your answer is the reason; a new coder round follows it.", requireReason: true },
            { value: "stop", description: "End the run. The branch keeps the work." },
          ],
        });

      let returned = inherited
        ? `This run continues the review-loop run ${input.continue}, which ended: ${inherited.ended}. ` +
          `The history goes on from it${input.task && inherited.task !== null ? `; the ${whose} follow-up is at the end of the task` : ""}.`
        : "(nothing: this is the first round)";
      let redCi = 0; // red CI runs in a row
      let lastScore = "none";
      let since = scores.length; // the stall check looks at the reviews after this one: those of this run, at first
      const ciText = (r) =>
        `\`${ci}\` exited ${r.code} after ${minutes(r.seconds)} of a budget of ${minutes(budgets.ci)}, at ${r.head}, with ` +
        `${r.dirty} uncommitted paths` +
        (r.fixed ? `, after the workflow committed what its first run fixed in the files ("${CI_FIXES}")` : "") +
        "." +
        (r.seconds >= budgets.ci
          ? ` It was stopped at that budget (\`${BUDGETS.ci[0]}\`), so the tests it did not reach have no result. A CI over ` +
            `its budget is red: what is slow there is made fast before anything else, and the budget is the owner's to raise.`
          : "") +
        ` Its whole output is in \`${r.log}\`: what a test did is read there (\`rg\`), not found out by running it again.` +
        // A green CI within its budget is that one line; its log holds the rest.
        (r.code === 0 && r.seconds < budgets.ci
          ? ""
          : `\n\nThe lines of it that name a result or an error, picked by their words:\n${r.found || "(none)"}\n\n` +
            `The end of it:\n${r.tail}`);
      const checksText = (ran) =>
        ran
          .map(
            (r) =>
              `\n\n### \`${r.command}\`, asked by ${r.by}: ${r.why}\n\nIt exited ${r.code} after ${minutes(r.seconds)}; its whole ` +
              `output is in \`${r.log}\`.\n\nThe lines of it that name a result or an error:\n${r.found || "(none)"}\n\nThe end of it:\n${r.tail}`,
          )
          .join("");
      let wanted = []; // the runs the last reviewer asked for: made after the next coder
      const logs = join(tmpdir(), `review-loop-${run.id.slice(0, 8)}`); // the whole output of the CI and of those runs
      const first = (inherited?.round ?? 0) + 1;
      const last = first + rounds - 1;
      // In an epic: what the sessions of a round are told of the rules of the system and of the requests between its
      // repositories.
      let epicText = "";
      const epicOf = (rows) =>
        fill(prompts.epic, {
          repo: input.epic.repo,
          rules: input.epic.rules ?? "(none: the root of the system keeps no shared rules)",
          ...boardText(rows, input.epic.repo),
        });
      const told = (round, kinds) => ({
        epic: epicText,
        task,
        ci,
        ciResult: lastCi,
        passScore,
        round,
        rounds: last,
        quiet: QUIET,
        ...setup,
        history: lastOf(history, kinds),
        answers: answers.join("\n\n") || "(none)",
      });
      // An answer of the owner starts a new coder round; `false` when the owner ends the run.
      const answered = (name, round, who, asked) =>
        Effect.gen(function* () {
          const answer = yield* askOwner(name, who, asked);
          if (Option.isSome(answer) && answer.value.choice === "stop") return false;
          const text = Option.isSome(answer)
            ? answer.value.reason
            : "(the owner left it unanswered: decide it yourself and say what you chose)";
          // Journaled for a run that continues this one.
          const entry = yield* step(
            `answer-${name}`,
            { returns: S.String },
            Effect.succeed(`### Round ${round}, ${who} asked: ${asked}\n${text}`),
          );
          answers.push(entry);
          returned = `The owner answered a question of ${who} of round ${round}: it is the last of the owner's answers.`;
          redCi = 0;
          return true;
        });

      for (let round = first; round <= last; round++) {
        yield* title(`r${round}/${last} ${headline}`);
        yield* keep(round);
        reached = round;
        if (input.epic)
          epicText = epicOf(
            yield* step(
              `board-${round}`,
              { returns: Board },
              Effect.flatMap(board(input.epic.id), (rows) =>
                Effect.map(markSeen(input.epic.id, input.epic.repo, rows), () => rows),
              ),
            ),
          );

        // Added here and not named in the prompt: a run of an older definition reads the same prompt files.
        const ciSection = `\n\n## The last run of the full CI\n\n<ci>\n${lastCi}\n</ci>`;
        // A coder that dies is followed by a new one in the same round, which finds the work of the dead one in the tree.
        const coded = yield* persist(
          `coder-${round}`,
          (name, more) =>
            session(name, `coder r${round}`, input.coder ?? CODER, CODER_TIMEOUT, CoderResult, fill(prompts.coder, { ...told(round, ["review"]), returned }) + limits + faqSection + ciSection + more),
          stuckOf(`the coder of round ${round}`),
        );
        if (coded === null) return yield* end(`the owner ended the run when the coder of round ${round} died`, setup);
        const c = coded.value;
        history.push(coderEntry(round, c));
        if (input.epic)
          yield* step(
            `board-save-${round}`,
            { returns: S.Void },
            Effect.asVoid(declare(input.epic.id, input.epic.repo, c.requests ?? [], c.answers ?? [])),
          );
        yield* step(`til-${round}`, { returns: S.Void }, Effect.asVoid(saveTil(input.project, `${run.id}/coder-${round}`, c.til)));
        if (c.status === "blocked" && c.question) {
          if (yield* answered(`owner-coder-${round}`, round, "the coder", c.question)) continue;
          return yield* end("the owner ended the run", setup);
        }

        const ciRun = yield* step(
          `ci-${round}`,
          { returns: Ci },
          Effect.gen(function* () {
            const log = join(logs, `ci-${round}.log`);
            yield* Effect.promise(() => mkdir(logs, { recursive: true }));
            const once = logged(ci, log, setup.worktree, budgets.ci);
            const clean = (yield* tree(setup.worktree)).dirty === 0;
            let r = yield* once;
            // What the CI fixed in tracked files (a formatter) is committed for it, and the CI runs once more on that
            // commit: no coder round goes to formatting. Only from a clean tree: a coder's unfinished work is not the
            // CI's. A commit with nothing to take, or one a hook refuses, changes nothing here.
            const fixed = clean && (yield* exec("git", ["commit", "--all", "--message", CI_FIXES], setup.worktree)).code === 0;
            if (fixed) r = yield* once;
            return { ...r, log, ...(yield* shown(log, setup.worktree, r.code === 0 ? 1500 : 6000)), fixed, ...(yield* tree(setup.worktree)) };
          }),
        );
        // The runs the sessions asked for: the coder's, and the last reviewer's. After the CI, one by one, where it ran.
        // shortcut: not beside the CI, which may commit a formatter's fixes and shares the folder's build and ports;
        // run them beside it once a project shows that its checks and its CI can share the folder.
        const runs = [...wanted.map((k) => ({ ...k, by: "the last reviewer" })), ...(c.checks ?? []).map((k) => ({ ...k, by: "the coder" }))].slice(0, CHECKS);
        wanted = [];
        const checked =
          runs.length === 0
            ? []
            : yield* step(
                `checks-${round}`,
                { returns: S.Array(Checked) },
                Effect.gen(function* () {
                  const ran = [];
                  for (const [i, k] of runs.entries()) {
                    const log = join(logs, `check-${round}-${i + 1}.log`);
                    const r = yield* logged(k.command, log, setup.worktree, CHECK_SECONDS);
                    ran.push({ ...k, ...r, log, ...(yield* shown(log, setup.worktree, r.code === 0 ? 1500 : 3000)) });
                  }
                  return ran;
                }),
              );
        lastCi = ciText(ciRun) + (checked.length > 0 ? `\n\n## The runs the sessions asked for, made after the CI${checksText(checked)}` : "");
        if (ciRun.code !== 0 && redCi < CI_RETURNS) {
          redCi++;
          returned = `The full CI is red: return ${redCi} of ${CI_RETURNS} before a reviewer looks at it. Its result is below.`;
          continue;
        }
        redCi = 0;

        // The board after the coder: the reviewer sees its answers, and a neighbour's request without one stops the pass.
        const asked = input.epic ? yield* step(`board-gate-${round}`, { returns: Board }, board(input.epic.id)) : [];
        if (input.epic) epicText = epicOf(asked);
        const open = input.epic ? unanswered(asked, input.epic.repo) : [];
        const brief = fill(prompts.reviewer, told(round, ["review", "coder"])) + limits + faqSection;
        const reviewed = yield* persist(
          `reviewer-${round}`,
          (name, more) =>
            session(name, `reviewer r${round}`, more ? (input.coder ?? CODER) : (input.reviewer ?? REVIEWER), REVIEWER_TIMEOUT, ReviewResult, brief + more),
          stuckOf(`the reviewer of round ${round}`),
        );
        if (reviewed === null) return yield* end(`the owner ended the run when the reviewer of round ${round} died`, setup);
        const r = reviewed.value;
        lastScore = `${r.score}/10`;
        scores.push(r.score);
        history.push(reviewEntry(round, r));
        wanted = r.checks ?? [];

        const now = yield* step(`tree-${round}`, { returns: Tree }, tree(setup.worktree));
        const short = [
          r.score < passScore && `the score ${r.score}/10 is under ${passScore}`,
          r.verdict !== "complete" && `the verdict is \`${r.verdict}\``,
          ciRun.code !== 0 && `the full CI is red`,
          now.head !== ciRun.head && `HEAD moved after the CI ran (${ciRun.head} to ${now.head})`,
          now.dirty > 0 && `${now.dirty} paths are not committed`,
          open.length > 0 && `${open.length} requests of other repositories have no answer (${open.map((q) => q.id).join(", ")})`,
        ].filter(Boolean);
        if (short.length === 0) {
          const summary = yield* finish(`passed: the review of round ${round} gave ${r.score}/10`, setup, "passed", r.score);
          return { branch: setup.branch, worktree: setup.worktree, head: now.head, score: r.score, rounds: round, summary };
        }
        returned =
          `The review of round ${round} sent the work back: ${short.join("; ")}. Its blocking items come first.`;

        if (round < last && stalled(scores, since)) {
          const decision = yield* asking(`stall-${round}`, {
            title: `The score stalls · ${headline}`,
            kind: "owner",
            data: {
              question:
                `The reviews of the last ${PATIENCE} rounds gave ${scores.slice(-PATIENCE).join(", ")} of 10, no gain of ` +
                `${MIN_GAIN} over the best before (${Math.max(...scores.slice(0, -PATIENCE))}). The last review:\n\n${r.review}`,
            },
            choices: [
              { value: "accept", description: "Take the work as it is: the run ends, and its summary lists what is left." },
              { value: "more", description: `Go on; asked again after ${PATIENCE} more reviews. A reason goes to the next coder.` },
              { value: "stop", description: "End the run. The branch keeps the work." },
            ],
          });
          // An answer withdrawn unanswered goes on, as T3 says of a question that times out.
          const choice = Option.isSome(decision) ? decision.value.choice : "more";
          if (choice === "stop") return yield* end("the owner ended the run when the score stalled", setup);
          if (choice === "accept") {
            const summary = yield* finish(
              `accepted by the owner when the score stalled at ${r.score}/10 in round ${round}`,
              setup,
              "accepted",
              r.score,
            );
            return { branch: setup.branch, worktree: setup.worktree, head: now.head, score: r.score, rounds: round, summary };
          }
          since = scores.length;
          const reason = Option.isSome(decision) ? decision.value.reason?.trim() : "";
          if (reason) {
            const entry = yield* step(
              `answer-stall-${round}`,
              { returns: S.String },
              Effect.succeed(`### Round ${round}, the score stalled; the owner went on: ${reason}`),
            );
            answers.push(entry);
            returned += "\nThe owner went on after the score stalled: the answer is the last of the owner's answers.";
          }
        }
      }
      return yield* end(`not passed by round ${last}, the last review gave ${lastScore}`, setup);
    }),
);
