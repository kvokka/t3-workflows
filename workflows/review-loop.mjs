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
// - What the CI fixes in the files by itself (a linter's own fixes) the workflow commits, and runs the CI again on
//   it. Formatting is the commit hook's, which adds its fixes to the coder's commit.
// - A question stops the run for the owner only when the work cannot go on: a coder that is `blocked`. The answer
//   starts a new coder round. A reviewer asks nothing. What waits for the owner without stopping the work (a choice
//   an agent made, a step by hand that the published work needs) is listed "For the owner", for the summary.
// - A session gets the task, every answer of the owner and the FAQ of the repository: the traps that sessions of
//   several runs reported, each on its own (lib/faq.mjs). Of the reports and reviews a session gets the last review
//   and the reports after it: the work is in git, what is left of it in the last review. A coder reports its traps in
//   `til`; a judge sorts them at the start of the next run on the repository, and no session is shown a report.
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
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { saveTil } from "./lib/faq.mjs";
import { afterReview, weighing } from "./lib/findings.mjs";
import { Seen, boardText, declare, declaredText, markSeen, seenBy, unanswered } from "./lib/requests.mjs";
import { comment, marker, question } from "./lib/github.mjs";
import { persist } from "./lib/persist.mjs";
import { Tree, exec, fill, signalParent, tree } from "./lib/shell.mjs";
import { CODER, CODER_TIMEOUT, CoderResult, Payload, Prompts, QUIET, REVIEWER, REVIEWER_TIMEOUT, ReviewResult, Setup } from "./lib/review-loop-schemas.mjs";
import { BUDGETS, Budgets, CHECKS, CI_FIXES, CI_RETURNS, Checked, Ci, budgetsOf, checksOf, ciOf, ciOfProject, minutes } from "./lib/review-loop-ci.mjs";
import { MIN_GAIN, PATIENCE, coderEntry, reviewEntry, sinceReview, stalled } from "./lib/review-loop-history.mjs";
import { Inherited, Kept, inherit, keptKey } from "./lib/review-loop-continue.mjs";
import { ending } from "./lib/review-loop-end.mjs";
import { placeOf, trapsOf } from "./lib/review-loop-setup.mjs";

export { sinceReview }; // for lib/review-loop.test.mjs

const { workflow, step, agent, ask, title, subject } = T3;
const S = Schema;

export default workflow(
  "review-loop",
  {
    version: 22,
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
      // The end of every run (lib/review-loop-end.mjs): a summary of the whole task, for `thread` and the run's result.
      const { finish, end } = ending({
        input,
        run,
        prompts,
        keep,
        workspaceOf,
        history,
        answers,
        state: () => ({ task, headline, lastCi }),
      });

      let inherited = null;
      // In an epic a follow-up comes from the epic: its board, or the owner through it.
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

      const placed = yield* step.try("setup", { returns: Setup }, placeOf(input, inherited));
      if (placed.outcome === "failed") return yield* end(placed.reason);
      const setup = placed.value;
      setupDone = setup;
      // The gate of the branch the run works on: its t3.json, not the project checkout's, which may be behind.
      const ciCommand = input.ci
        ? { outcome: "done", value: input.ci }
        : yield* step.try("ci-command", { returns: S.String }, ciOfProject(setup.worktree));
      if (ciCommand.outcome === "failed") return yield* end(ciCommand.reason);
      const ci = ciCommand.value;
      const budgets = yield* step("budgets", { returns: Budgets }, budgetsOf(setup.worktree));
      const limits =
        `\n\n## The limits of time\n\nOne test: ${minutes(budgets.test)} (\`${BUDGETS.test[0]}\`). The full CI: ` +
        `${minutes(budgets.ci)} (\`${BUDGETS.ci[0]}\`): the workflow stops it there, and it is then red.`;

      const workspace = workspaceOf(setup);
      const faqSection = yield* trapsOf({ input, workspace, headline, prompts });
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
      const told = (round) => ({
        epic: epicText,
        task,
        ci,
        ciResult: lastCi,
        passScore,
        round,
        rounds: last,
        quiet: QUIET,
        ...setup,
        history: sinceReview(history),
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
            (yield* step(
              `board-${round}`,
              { returns: Seen },
              Effect.flatMap(seenBy(input.epic.id, input.epic.repo), (seen) => Effect.as(markSeen(input.epic.id, input.epic.repo, seen.rows), seen)),
            )).rows,
          );

        // Added here and not named in the prompt: a run of an older definition reads the same prompt files.
        const ciSection = `\n\n## The last run of the full CI\n\n<ci>\n${lastCi}\n</ci>`;
        // A coder that dies is followed by a new one in the same round, which finds the work of the dead one in the tree.
        const coded = yield* persist(
          `coder-${round}`,
          (name, more) =>
            session(name, `coder r${round}`, input.coder ?? CODER, CODER_TIMEOUT, CoderResult, fill(prompts.coder, { ...told(round), returned }) + limits + faqSection + ciSection + more),
          stuckOf(`the coder of round ${round}`),
        );
        if (coded === null) return yield* end(`the owner ended the run when the coder of round ${round} died`, setup);
        const c = coded.value;
        history.push(coderEntry(round, c));
        if (input.epic)
          yield* step(
            `board-save-${round}`,
            { returns: S.String },
            Effect.as(declare(input.epic.id, input.epic.repo, c.requests ?? [], c.answers ?? []), declaredText(c.requests ?? [], c.answers ?? [])),
          );
        yield* step(
          `til-${round}`,
          { returns: S.String },
          Effect.as(
            saveTil(input.project, `${run.id}/coder-${round}`, c.til),
            c.til.map((t) => `- (${t.cost}) ${t.fact}`).join("\n") || "the coder learned nothing to save",
          ),
        );
        if (c.status === "blocked" && c.question) {
          if (yield* answered(`owner-coder-${round}`, round, "the coder", c.question)) continue;
          return yield* end("the owner ended the run", setup);
        }

        const ciRun = yield* step(
          `ci-${round}`,
          { returns: Ci },
          ciOf(round, { ci, logs, setup, budgets }),
        );
        // The runs the sessions asked for: the coder's, and the last reviewer's. After the CI, one by one, where it ran.
        // shortcut: not beside the CI, which may commit a linter's fixes and shares the folder's build and ports;
        // run them beside it once a project shows that its checks and its CI can share the folder.
        const runs = [...wanted.map((k) => ({ ...k, by: "the last reviewer" })), ...(c.checks ?? []).map((k) => ({ ...k, by: "the coder" }))].slice(0, CHECKS);
        wanted = [];
        const checked =
          runs.length === 0
            ? []
            : yield* step(
                `checks-${round}`,
                { returns: S.Array(Checked) },
                checksOf(round, runs, { logs, setup }),
              );
        lastCi = ciText(ciRun) + (checked.length > 0 ? `\n\n## The runs the sessions asked for, made after the CI${checksText(checked)}` : "");
        if (ciRun.code !== 0 && redCi < CI_RETURNS) {
          redCi++;
          returned = `The full CI is red: return ${redCi} of ${CI_RETURNS} before a reviewer looks at it. Its result is below.`;
          continue;
        }
        redCi = 0;

        // The board after the coder: the reviewer sees its answers, and a neighbour's request without one stops the pass.
        const asked = input.epic ? (yield* step(`board-gate-${round}`, { returns: Seen }, seenBy(input.epic.id, input.epic.repo))).rows : [];
        if (input.epic) epicText = epicOf(asked);
        const open = input.epic ? unanswered(asked, input.epic.repo) : [];
        const brief = fill(prompts.reviewer, told(round)) + limits + faqSection;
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
        // What affects the work; a score under `passScore` with none of it is no reason to ask the owner.
        const left = [
          weighing(r.findings, "blocking").length > 0 && "the review holds blocking findings",
          ciRun.code !== 0 && `the full CI is red`,
          now.head !== ciRun.head && `HEAD moved after the CI ran (${ciRun.head} to ${now.head})`,
          now.dirty > 0 && `${now.dirty} paths are not committed`,
          open.length > 0 && `${open.length} requests of other repositories have no answer (${open.map((q) => q.id).join(", ")})`,
        ].filter(Boolean);
        const short = [r.score < passScore && `the score ${r.score}/10 is under ${passScore}`, ...left].filter(Boolean);
        const done = (disposition, outcome) =>
          Effect.map(finish(outcome, setup, disposition, r.score), (summary) => ({
            branch: setup.branch,
            worktree: setup.worktree,
            head: now.head,
            score: r.score,
            rounds: round,
            summary,
          }));
        if (short.length === 0) return yield* done("passed", `passed: the review of round ${round} gave ${r.score}/10`);
        returned =
          `The review of round ${round} sent the work back: ${short.join("; ")}. Its blocking items come first.`;

        const next = afterReview(left, round === last, stalled(scores, since));
        if (next === "take")
          return yield* done(
            "accepted",
            `taken as it is, without asking the owner: the review of round ${round} gave ${r.score}/10, under ${passScore}, ` +
              `${round === last ? "no round is left" : "the score stalls"}, and nothing that affects the work is left, only what ` +
              "that review lists as desirable",
          );
        if (next === "ask") {
          const decision = yield* asking(`stall-${round}`, {
            title: `The score stalls · ${headline}`,
            kind: "owner",
            data: {
              question:
                `The reviews of the last ${PATIENCE} rounds gave ${scores.slice(-PATIENCE).join(", ")} of 10, no gain of ` +
                `${MIN_GAIN} over the best before (${Math.max(...scores.slice(0, -PATIENCE))}), and what affects the work is ` +
                `left: ${left.join("; ")}. The last review:\n\n${history.at(-1)}`,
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
          if (choice === "accept")
            return yield* done("accepted", `accepted by the owner when the score stalled at ${r.score}/10 in round ${round}`);
          since = scores.length;
          const reason = Option.isSome(decision) ? decision.value.reason?.trim() : "";
          if (reason) {
            answers.push(`### Round ${round}, the score stalled; the owner went on: ${reason}`);
            returned += "\nThe owner went on after the score stalled: the answer is the last of the owner's answers.";
          }
        }
      }
      return yield* end(`not passed by round ${last}, the last review gave ${lastScore}`, setup);
    }),
);
