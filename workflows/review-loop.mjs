// review-loop: one task through rounds of a coder, the project's full CI and a reviewer, until a review passes. Each
// round is a new session of each agent; the run works in `worktree`, else where `thread` does, else in the project's
// checkout, and pushes nothing.
//
//   t3 workflow start review-loop --key <unique> --input '{"project":"/abs/repo","thread":"<id>","task":"..."}'
//
// Its design and its input: review-loop/README.md. What the workflows share: README.md.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existingWorktree } from "./lib/sessions.mjs";
import { lessons, clearReceipt } from "./lib/lessons.mjs";
import { afterReview, weighing } from "./lib/findings.mjs";
import { Seen, boardText, declare, declaredText, markSeen, seenBy, unanswered } from "./lib/requests.mjs";
import { ASKS, comment, marker, questions } from "./lib/github.mjs";
import { persist } from "./lib/persist.mjs";
import { LOOP, LOOP_ROUNDS, Tree, bullets, fill, readPrompts, send, tree } from "./lib/shell.mjs";
import { CODER, CODER_TIMEOUT, CoderResult, Payload, LOOP_QUIET, REVIEWER, REVIEWER_TIMEOUT, ReviewResult, Setup } from "./lib/review-loop-schemas.mjs";
import { Budgets, CI_FIXES, CI_RETURNS, Checked, Ci, budgetsOf, checksFrom, checksOf, ciOf, ciOfProject, minutes } from "./lib/review-loop-ci.mjs";
import { MIN_GAIN, PATIENCE, coderEntry, reviewEntry, sinceReview, stalled } from "./lib/review-loop-history.mjs";
import { Inherited, Kept, inherit, keptKey } from "./lib/review-loop-continue.mjs";
import { live } from "./lib/live.mjs";
import { ending } from "./lib/review-loop-end.mjs";
import { placeOf } from "./lib/review-loop-setup.mjs";
import { step } from "./lib/step.mjs";

const { workflow, agent, title, subject, tags } = T3;
const S = Schema;

export default workflow(
  LOOP,
  {
    version: 29,
    payload: Payload,
    asks: ASKS,
    // A loop another run waits for is told by that run. One of its own that is cancelled says so on its issue and to its thread.
    onEnd: (input, end) =>
      Effect.gen(function* () {
        yield* clearReceipt(end.id);
        if (end.outcome !== "cancelled" || input.waited) return;
        const text = `## The review loop \`${end.id}\` was cancelled\n\n${end.reason ?? "No reason was given."}\n\nIts work stays where it was made, as its last round left it.`;
        if (input.issue) yield* comment(input.project, input.issue, marker(LOOP, end.id, "cancelled"), text);
        // Last: a send that fails fails the `onEnd`, which T3 shows, and its next try sends only this again.
        if (input.thread) yield* send(input.thread, text);
      }),
  },
  (input, run) =>
    Effect.gen(function* () {
      const passScore = input.passScore ?? 9;
      const rounds = input.rounds ?? LOOP_ROUNDS;
      if (!Number.isFinite(passScore) || passScore < 0 || passScore > 10 || !Number.isInteger(rounds) || rounds < 1)
        return yield* Effect.fail(new Error("passScore must be 0..10 and rounds a positive integer"));
      const prompts = yield* step(
        "prompts",
        { returns: S.Record(S.String, S.String) },
        readPrompts(new URL("./review-loop/", import.meta.url), ["coder", "reviewer", "summary", "epic"]),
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
      if (input.waited) yield* tags([input.waited.tag]);

      // The agents work in the thread's place: its worktree, or the project's checkout.
      const workspaceOf = (setup) =>
        setup.worktree === input.project
          ? { type: "root" }
          : existingWorktree(setup.worktree, setup.branch === "HEAD" ? undefined : setup.branch);
      // What a run that continues this one takes over, kept once the run has its place, at the start of each round and
      // at the end.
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
        task = input.task ? `${inherited.task}\n\n## The ${whose} follow-up\n\n${input.task}` : inherited.task;
      }
      if (!task.trim()) return yield* end(`the input has no "task"`);
      headline = task.trim().split("\n")[0].replace(/^#+ /, "").slice(0, 70);

      const placed = yield* step.try("setup", { returns: Setup }, placeOf(input, inherited));
      if (placed.outcome === "failed") return yield* end(placed.reason);
      const setup = placed.value;
      setupDone = setup;
      yield* keep("setup");
      // The gate of the branch the run works on: its t3.json, not the project checkout's, which may be behind.
      const ciCommand = input.ci
        ? { outcome: "done", value: input.ci }
        : yield* step.try("ci-command", { returns: S.String }, ciOfProject(setup.worktree));
      if (ciCommand.outcome === "failed") return yield* end(ciCommand.reason);
      const ci = ciCommand.value;
      const budgetRead = yield* step.try("budgets", { returns: Budgets }, budgetsOf(setup.worktree));
      if (budgetRead.outcome === "failed") return yield* end(budgetRead.reason);
      const budgets = budgetRead.value;

      const workspace = workspaceOf(setup);
      const { recall, learn } = lessons({ input, run, setup, task, answers, ci });
      const session = (name, role, model, timeout, returns, prompt, context, more) =>
        Effect.gen(function* () {
          const hints = yield* recall(name);
          const brief = fill(prompt, { ...context, hints }) + more;
          const result = yield* agent.try(name, {
            project: input.project,
            workspace,
            model,
            title: `${headline} · ${role}`,
            timeout,
            quiet: LOOP_QUIET,
            returns,
            brief,
          });
          return { ...result, name, brief };
        });
      const validSession = (name, start, valid, tell) => Effect.gen(function* () {
        for (let n = 0; ; n++) {
          const result = yield* persist(n ? `${name}-correct-${n}` : name, start, tell);
          if (result === null) return null;
          const error = valid(result.value);
          if (!error) return result;
          start = ((previous, message) => (stepName, more) => previous(stepName, `${more}\n\nYour previous result was invalid: ${message}. Correct it.`))(start, error);
        }
      });
      const where = `The work is in ${setup.worktree}, on ${setup.branch}: \`git diff ${setup.base}..HEAD\` there.`;
      // Who is told when a session died twice, and what they look at.
      const stuckOf = (who) => ({
        runId: run.id,
        who,
        cwd: setup.worktree,
        issue: input.issue,
        thread: input.watcher ?? input.thread,
        where,
      });
      const asking = questions(setup.worktree, input.issue, run.id, input);

      let returned = inherited
        ? `This run continues the review-loop run ${input.continue}, which ended: ${inherited.ended}. ` +
          `The history goes on from it${input.task ? `; the ${whose} follow-up is at the end of the task` : ""}.`
        : "(nothing: this is the first round)";
      let redCi = 0; // red CI runs in a row
      let lastScore = "none";
      let since = scores.length; // the stall check looks at the reviews after this one: those of this run, at first
      const ciText = (r) =>
        `\`${ci}\` exited ${r.code} after ${minutes(r.seconds)} of a budget of ${minutes(budgets.ci)}, at ${r.head}, with ` +
        `${r.dirty} uncommitted paths.` +
        (r.timedOut ? " The workflow stopped it at its budget. Tests it did not reach have no result." : "") +
        ` Its whole output is in \`${r.log}\`.` +
        r.excerpt +
        r.previous.map((p) =>
          `\n\nBefore the workflow committed "${CI_FIXES}", the CI exited ${p.code} after ${minutes(p.seconds)}` +
          `${p.timedOut ? " (stopped at its budget)" : ""}. Its whole output is in \`${p.log}\`.`,
        ).join("");
      const checksText = (ran) =>
        ran.map((r) =>
          `\n\n### \`${r.command}\`, asked by ${r.by}: ${r.why}\n\n` +
          (r.skipped ? `Skipped: ${r.skipped}.` :
            `It exited ${r.code} after ${minutes(r.seconds)}${r.timedOut ? " (stopped at its budget)" : ""}. Its whole output is in \`${r.log}\`.${r.excerpt}`),
        ).join("");
      let wanted = []; // the runs the last reviewer asked for: made after the next coder
      const logs = join(tmpdir(), `review-loop-${run.id.slice(0, 8)}`); // the whole output of the CI and of those runs
      const first = (inherited?.round ?? 0) + 1;
      let last = first + rounds - 1;
      // In an epic: what the sessions of a round are told of the rules of the system and of the requests between its
      // repositories.
      let epicText = "";
      const epicOf = (rows) =>
        fill(prompts.epic, {
          repo: input.epic.repo,
          rules: input.epic.rules,
          ...boardText(rows, input.epic.repo),
        });
      const told = (round) => ({
        epic: epicText,
        task,
        ci,
        ciResult: lastCi,
        testBudget: minutes(budgets.test),
        ciBudget: minutes(budgets.ci),
        passScore,
        round,
        rounds: last,
        quiet: LOOP_QUIET,
        ...setup,
        history: sinceReview(history),
        answers: answers.join("\n\n") || "(none)",
      });
      // An answer of the owner starts a new coder round, one past the last where none is left; `false` when the owner ends
      // the run.
      const answered = (name, round, who, asked) =>
        Effect.gen(function* () {
          const answer = yield* asking(name, {
            title: `Question of ${who} · ${headline}`,
            kind: "question",
            decide: `${who[0].toUpperCase()}${who.slice(1)} of round ${round} needs your decision`,
            why: "the work cannot go on without it, and what does not depend on it is done.",
            facts: [asked],
            folded: { "What was done in this round": history.at(-1), "Where the work is": where },
            choices: [
              { value: "answer", description: "Your answer is the reason; a new coder round follows it.", requireReason: true },
              { value: "stop", description: "End the run. The branch keeps the work." },
            ],
          });
          if (Option.isSome(answer) && answer.value.choice === "stop") return false;
          const text = Option.isSome(answer)
            ? answer.value.reason
            : "(the owner left it unanswered: decide it yourself and say what you chose)";
          answers.push(`### Round ${round}, ${who} asked: ${asked}\n${text}`);
          returned = `The owner answered a question of ${who} of round ${round}: it is the last of the owner's answers.`;
          redCi = 0;
          last = Math.max(last, round + 1);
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

        // A coder that dies is followed by a new one in the same round, which finds the work of the dead one in the tree.
        const coded = yield* validSession(
          `coder-${round}`,
          (name, more) =>
            session(name, `coder r${round}`, input.coder ?? CODER, CODER_TIMEOUT, CoderResult, prompts.coder, { ...told(round), returned }, more),
          (c) => c.status === "blocked" && !c.question?.trim() ? "blocked requires a meaningful question" : "",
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
        yield* learn(coded.name, c.observations, coded.brief);
        if (c.status === "blocked" && c.question) {
          if (yield* answered(`owner-coder-${round}`, round, "the coder", c.question)) continue;
          return yield* end("the owner ended the run", setup);
        }

        const ciRun = yield* live(
          `ci-${round}`,
          { returns: Ci },
          (prints) => ciOf(round, { ci, logs, setup, budgets, prints }),
        );
        // The runs the sessions asked for: the coder's, and the last reviewer's. After the CI, one by one, where it ran.
        // shortcut: not beside the CI, which may commit a linter's fixes and shares the folder's build and ports;
        // run them beside it once a project shows that its checks and its CI can share the folder.
        const runs = [...checksFrom(wanted, "the last reviewer"), ...checksFrom(c.checks ?? [], "the coder")];
        wanted = [];
        const checked =
          runs.length === 0
            ? []
            : yield* live(
                `checks-${round}`,
                { returns: S.Array(Checked) },
                (prints) => checksOf(round, runs, { logs, setup, prints }),
              );
        lastCi = ciText(ciRun) + (checked.length > 0 ? `\n\n## Checks requested by the sessions${checksText(checked)}` : "");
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
        const reviewed = yield* validSession(
          `reviewer-${round}`,
          (name, more) =>
            session(name, `reviewer r${round}`, more ? (input.coder ?? CODER) : (input.reviewer ?? REVIEWER), REVIEWER_TIMEOUT, ReviewResult, prompts.reviewer, told(round), more),
          (r) => !Number.isFinite(r.score) || r.score < 0 || r.score > 10 ? "score must be a number from 0 to 10" :
            r.findings.some((f) => !f.text.trim()) ? "findings must have text" :
            (r.score < passScore) !== r.findings.some((f) => f.weight === "blocking") ? "score and blocking findings contradict each other" : "",
          stuckOf(`the reviewer of round ${round}`),
        );
        if (reviewed === null) return yield* end(`the owner ended the run when the reviewer of round ${round} died`, setup);
        const r = reviewed.value;
        lastScore = `${r.score}/10`;
        scores.push(r.score);
        history.push(reviewEntry(round, r));
        wanted = r.checks ?? [];
        yield* learn(reviewed.name, r.observations, reviewed.brief);

        const now = yield* step(`tree-${round}`, { returns: Tree }, tree(setup.worktree));
        // The score and the state of the work both gate the round.
        const blocking = weighing(r.findings, "blocking");
        const left = [
          blocking.length > 0 && "the review holds blocking findings",
          ciRun.code !== 0 && `the full CI is red`,
          !ciRun.stable && `the tree changed or was dirty during the full CI`,
          now.head !== ciRun.head && `HEAD moved after the CI ran (${ciRun.head} to ${now.head})`,
          now.dirty > 0 && `${now.dirty} paths are not committed`,
          open.length > 0 && `${open.length} requests of other repositories have no answer (${open.map((q) => q.id).join(", ")})`,
        ].filter(Boolean);
        const short = [r.score < passScore && `the score ${r.score}/10 is under ${passScore}`, ...left].filter(Boolean);
        const done = (disposition, outcome) =>
          Effect.map(finish(outcome, setup, disposition, r.score, now), ({ summary, outcome, head }) => ({
            outcome, // T3 shows the first in the row of the run
            summary,
            score: r.score,
            rounds: round,
            branch: setup.branch,
            worktree: setup.worktree,
            head,
          }));
        if (short.length === 0) return yield* done("passed", `passed: the review of round ${round} gave ${r.score}/10`);
        returned =
          `The review of round ${round} sent the work back: ${short.join("; ")}. Its blocking items come first.`;

        const next = afterReview(left, round === last, stalled(scores, since));
        if (next === "ask") {
          const decision = yield* asking(`stall-${round}`, {
            title: `The score stalls · ${headline}`,
            kind: "work",
            decide: "Take the work with the faults below, give it more rounds, or end the run?",
            why:
              `the last ${PATIENCE} reviews gave ${scores.slice(-PATIENCE).join(", ")} of 10, against ` +
              `${Math.max(...scores.slice(0, -PATIENCE))} at best before: more rounds may bring it no further. It is round ${round} of ${last}.`,
            // The first of `left` only says that there are blocking findings: here they are told themselves.
            facts: [`## What is left\n\n${bullets([...blocking, ...left.slice(blocking.length > 0 ? 1 : 0)])}`],
            folded: { "The whole last review": history.at(-1), "Where the work is": where },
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
