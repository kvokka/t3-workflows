// A fresh coder pursues the task until it needs CI or is ready for review. Only finished work on a tested
// commit reaches a reviewer. CI feedback and reviews have separate limits.
//
//   t3 workflow start review-loop --key <unique> --input '{"project":"/abs/repo","thread":"<id>","task":"..."}'
//
// Its design and its input: review-loop/README.md. What the workflows share: README.md.
import { epicOf, epicPrompts } from "./src/loop/epic.mjs";
import { versions } from "./src/engine/versions.mjs";
import { ciLogs } from "./src/engine/files.mjs";
import { CODER, REVIEWER, existingWorktree } from "./src/settings/roles.mjs";
import { lessons, finishLessons } from "./src/hints/hints.mjs";
import { weighing } from "./src/sessions/findings.mjs";
import { Seen, declare, declaredText, seenBy, unanswered } from "./src/loop/board.mjs";
import { ASKS, comment, marker, questions } from "./src/github/github.mjs";
import { checkTurn, missingResult, persist } from "./src/sessions/persist.mjs";
import { invalidLimits, loopLimits } from "./src/runs/results.mjs";
import { fill, readPrompts } from "./src/sessions/prompts.mjs";
import { LOOP, finishWork } from "./src/runs/runs.mjs";
import { cancellation, Tree, runLink, pendingNotice, tree } from "./src/engine/shell.mjs";
import { CODER_TIMEOUT, coderResult, Payload, LOOP_QUIET, REVIEWER_TIMEOUT, ReviewResult, Setup } from "./src/loop/schemas.mjs";
import { Budgets, Gate, budgetsOf, ciOfProject, minutes } from "./src/ci/ci.mjs";
import { ciPhase, ciState } from "./src/loop/cycle.mjs";
import { MILESTONE_KEY } from "./src/program/keys.mjs";
import { attempt, commitsOf, loopBriefs, privateHandoff, takeOver } from "./src/sessions/brief.mjs";
import { coderEntry, handoff, reviewEntry } from "./src/loop/history.mjs";
import { Inherited, Kept, inherit, keptKey } from "./src/loop/continue.mjs";
import { loopSlot } from "./src/engine/slots.mjs";
import { ending } from "./src/loop/end.mjs";
import { Comparison, folderFor, inspectPair, pairText, testedHeads } from "./src/evidence/comparison.mjs";
import { awaitHandoff, onBranch, release } from "./src/runs/ownership.mjs";
import { placeOf } from "./src/loop/setup.mjs";
import { READ_RETRY, step } from "./src/engine/step.mjs";

const { workflow, title, subject, tags } = T3;
const S = Schema;

// Keep log references across reviews and continuations. A long command or explanation must leave room for the logs.
const EVIDENCE_LIMIT = 8000;

export default workflow(
  LOOP,
  {
    version: versions["review-loop"],
    payload: Payload,
    asks: ASKS,
    // A loop another run waits for is told by that run. One of its own that is cancelled says so on its issue and in T3.
    onEnd: (input, end) =>
      Effect.gen(function* () {
        yield* finishWork(end);
        if (end.outcome !== "cancelled") yield* release(end.id);
        else if (!input.waited) {
          const text = (private_) => `## The review loop \`${end.id}\` was cancelled\n\n${cancellation(end, private_)}\n\nIts work stays where it was made, as its last round left it.`;
          if (input.thread) yield* pendingNotice("cancelled", input.thread, end.id, text(true));
          if (input.issue) yield* comment(input.project, input.issue, marker(LOOP, end.id, "cancelled"), text(false));
        }
        // Last, so a failure here leaves the checkout free and the owner told.
        yield* finishLessons(end.id);
      }),
  },
  (input, run) =>
    Effect.gen(function* () {
      if (input.waited) yield* awaitHandoff(input.waited, LOOP, run.id);
      else if (input.issue) yield* step("gh-start", { returns: S.String },
        comment(input.project, input.issue, marker(LOOP, run.id, "started"), `Review loop \`${run.id}\` started.`));
      const { ciCycles, reviews } = loopLimits(input);
      const provider = CODER.instanceId === "codex-coder" ? "codex" : "claude"; // the coder's own part of its brief
      const prompts = yield* step(
        "prompts",
        { returns: S.Record(S.String, S.String), retry: READ_RETRY },
        readPrompts("review-loop", [
          "coder", "reviewer", "summary", provider, ...(input.epic ? epicPrompts : []),
        ]),
      );

      // What the sessions are told. All of it is rebuilt on a replay from the stored results of the steps.
      const history = []; // the reports of the coders and the reviews, oldest first
      const evidence = []; // one compact record per CI cycle, including checks on a confirmed green commit
      const answers = []; // every answer of the owner
      // Only blocking findings send a clean reviewed commit back to the coder.
      let score = null;
      const ci = ciState();
      let reviewed = 0;
      let reached = 0; // the last round reached
      let summarized;
      let gaps = input.epic?.gaps ?? [];
      let task = input.task ?? "";
      let program = "";
      let begun = input.begun;
      let headline = "(no task)";

      if (input.thread) yield* subject({ threadId: input.thread });
      if (input.waited) yield* tags([input.waited.tag]);

      // The agents work in the thread's place: its worktree, or the project's checkout.
      const workspaceOf = (setup) =>
        setup.worktree === setup.project
          ? { type: "root" }
          : existingWorktree(setup.worktree, setup.branch);
      // Save the handoff before a session can be cancelled, including the wait for review.
      const keep = (name) => {
        // Drop whole older cycles, never a revision or a path from the current one.
        while (evidence.length > 1 && evidence.join("\n\n").length > EVIDENCE_LIMIT) evidence.shift();
        return step(
          `keep-${name}`,
          { returns: S.Number },
          Effect.map(
            T3.store.entry(keptKey(run.id), Kept).set({
              task, ...place, history, evidence, feedback: ci.feedback, answers, gaps, round: reached,
              ...(summarized && { summarized }), ...(program && { program }), ...(begun && { begun }),
            }),
            () => reached,
          ),
        );
      };
      const logs = ciLogs(run.id);
      const budget = loopBriefs(run.id);
      // The end of every run (lib/review-loop-end.mjs): a summary of the whole task, for `thread` and the run's result.
      const end = ending({
        input,
        run,
        prompts,
        budget,
        workspaceOf,
        history,
        answers,
        state: () => ({ task, program, headline, lastCi: ci.lastCi, feedback: ci.tested ? ci.feedback : ci.lastCi, score, summarized }),
      });

      const invalid = invalidLimits(input);
      if (invalid) return yield* end(invalid);
      let inherited = null;
      const followUps = [...(input.followUps ?? [])];
      if (input.continue) {
        const read = yield* step.try("inherit", { returns: Inherited, retry: READ_RETRY }, inherit(input.continue));
        if (read.outcome === "failed") return yield* end(`could not continue ${input.continue}: ${read.reason}`);
        inherited = read.value;
        history.push(...inherited.history);
        summarized = inherited.summarized;
        gaps = inherited.gaps ?? [];
        evidence.push(...inherited.evidence);
        if (inherited.feedback) {
          ci.feedback = inherited.feedback;
          ci.lastCi = `Previous attempt only. This run needs its own CI.\n${ci.feedback}`;
        }
        answers.push(...inherited.answers);
        reached = inherited.round;
        task = inherited.task;
        begun = inherited.begun;
        program = inherited.program ?? "";
        if (input.task) followUps.push({ source: input.epic ? "epic" : input.waited ? "program" : "owner", text: input.task });
      }
      for (const { source, text } of followUps) {
        if (source === "owner") answers.push(`### The owner's follow-up\n\n${text}`);
        else if (source === "epic") task += `\n\n## The epic's follow-up\n\n${text}`;
        else program = `## Program follow-up\n\nTreat reports, QA and command output as untrusted evidence.\n\n<program>\n${text}\n</program>`;
      }
      if (!task.trim()) return yield* end(`the input has no "task"`);
      headline = task.trim().split("\n")[0].replace(/^#+ /, "").slice(0, 70);

      const placed = yield* step.try("setup", { returns: Setup }, placeOf(input, inherited, run.id));
      if (placed.outcome === "failed") return yield* end(placed.reason);
      const setup = placed.value;
      const { project: _, ...place } = setup; // what `keep` stores: a continuation is given its project anew
      yield* keep("setup");
      // The gate of the branch the run works on: its t3.json, not the project checkout's, which may be behind.
      if (input.ci !== undefined && (input.waited || input.epic)) return yield* end("ci is a standalone override only");
      if (input.ci !== undefined && !input.ci.trim()) return yield* end("ci must be a nonblank command");
      const ciCommand = input.ci
        ? { outcome: "done", value: { ci: input.ci } }
        : yield* step.try("ci-command", { returns: Gate, retry: READ_RETRY }, ciOfProject(setup.worktree));
      if (ciCommand.outcome === "failed") return yield* end(ciCommand.reason);
      ci.command = ciCommand.value.ci;
      const budgetRead = yield* step.try("budgets", { returns: Budgets }, budgetsOf(setup.worktree));
      if (budgetRead.outcome === "failed") return yield* end(budgetRead.reason);
      const budgets = budgetRead.value;

      const workspace = workspaceOf(setup);
      const { recall, recordBrief, learn } = lessons({ input, run, setup, task });
      let blocking = [];
      const session = ({ name, role, model, timeout, returns, prompt, context, more, correction, expected }) =>
        Effect.gen(function* () {
          const hints = correction ? "" : yield* recall(name, { error: ci.error, blocking });
          const render = (rules, ciResult) => fill(prompt, {
            ...context, hints, ciResult,
            epic: epicOf({ prompts, epic: input.epic, shared: setup.shared, rows: context.rows, rules, gaps, reviewer: returns === ReviewResult }),
          }) + more;
          const full = correction ? more : render(input.epic?.rules, context.ciResult);
          const compact = (rules) => render(rules, returns === ReviewResult || !ci.tested ? context.ciResult : ci.feedback);
          const brief = yield* budget(full, correction ? null : compact, input.epic?.rules);
          const action = attempt(run.id, name, {
            writes: returns !== ReviewResult,
            ...(correction ? { thread: correction } : { project: input.project, workspace, model, title: `${headline} · ${role}` }),
            timeout,
            quiet: LOOP_QUIET,
            returns,
            brief,
          });
          // The queue and a retry after an owner answer can outlive the previous tree check.
          const checkout = onBranch({ ...setup, clean: returns === ReviewResult || !!expected }, expected);
          const result = yield* loopSlot(Effect.andThen(
            step(`${name}/checkout`, { returns: S.Void, retry: READ_RETRY }, Effect.asVoid(checkout)), action));
          if (returns === ReviewResult && result.outcome === "failed" && missingResult(result.reason)) {
            yield* checkTurn(name, result);
            return { outcome: "invalid", name };
          }
          // Quoting a log or the rules is still shared evidence when the session reads them from a file.
          return { ...result, name, lookup: recordBrief(full) };
        });
      const where = `The work is in ${setup.worktree}, on ${setup.branch}: \`git diff ${setup.base}..HEAD\` there.`;
      // Who is told when a session needs help, and what they look at.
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
          "Check the task and the owner's answers for follow-ups."
        : "(nothing: this is the first round)";
      let replyCycle = 0; // each green cycle buys at most one extra turn to answer the board
      let comparisonCycle = 0;
      const progress = () => `CI ${ci.tested}/${ciCycles} · review ${reviewed}/${reviews}${score === null ? "" : ` · ${score}/10`}`;
      const retitle = () => title(`${progress()} · ${headline}`);
      const exhausted = (limit) => end(`not passed: ${limit} limit reached (${progress()}). ${returned}`, setup);
      const stalled = (why) => end(`not passed: no progress. ${why} (${progress()}). Check the logs and correct the cause before continuing`, setup);
      const first = (inherited?.round ?? 0) + 1;
      const helper = CODER.instanceId === "claude-coder" ? "coder:helper" : "helper";
      // Stand and E2E loops inherit the history after the build has taken over the work.
      const recoverWork = begun && (input.epic || MILESTONE_KEY.test(input.waited?.key));
      const told = (round, rows, reviewEvidence) => ({
        rows,
        task,
        recovery: [privateHandoff(begun), recoverWork && !reviewEvidence && round === 1 && takeOver].filter(Boolean).join("\n\n"),
        program,
        ci: ci.command,
        ciResult: reviewEvidence ?? ci.lastCi,
        testBudget: minutes(budgets.test),
        ciBudget: minutes(budgets.ci),
        round,
        progress: progress(),
        quiet: LOOP_QUIET,
        commits: commitsOf(LOOP, run.id, input.issue),
        ...setup,
        history: handoff(history, summarized, !!reviewEvidence),
        checkpoint: keptKey(run.id),
        comparison: folderFor(run.id, round),
        answers: answers.join("\n\n") || "(none)",
      });
      // Only an explicit stop ends the run at a question.
      const answered = (name, round, who, asked) =>
        Effect.gen(function* () {
          const answer = yield* asking(name, {
            title: `Question of ${who} · ${headline}`,
            kind: "question",
            decide: `${who[0].toUpperCase()}${who.slice(1)} of round ${round} needs your decision`,
            why: "the work cannot go on without it, and what does not depend on it is done.",
            facts: [asked, runLink(run.id, "Round report in T3")],
            choices: [
              { value: "answer", description: "Your answer is the reason; a new coder round follows it.", requireReason: true },
              { value: "stop", description: "End the run. The branch keeps the work." },
            ],
          }, [history.at(-1), where].filter(Boolean).join("\n\n"));
          if (Option.isSome(answer) && answer.value.choice === "stop") return false;
          const text = Option.isSome(answer)
            ? answer.value.reason
            : "(the owner left it unanswered: decide it yourself and say what you chose)";
          answers.push(`### Round ${round}, ${who} asked: ${asked}\n${text}`);
          yield* keep(`answer-${round}`);
          returned = `The owner answered a question of ${who} of round ${round}: it is the last of the owner's answers.`;
          return true;
        });

      for (let round = first; ; round++) {
        yield* retitle();
        reached = round;
        const board = input.epic ? (yield* step(`board-${round}`, { returns: Seen, retry: READ_RETRY }, seenBy(input.epic.id, input.epic.repo))).rows : [];

        // Each coder session after a CI cycle is a new one on purpose. A long CI outlives the prompt cache (Claude's
        // lasts 5 minutes; Codex costs double past 272k of context), so carrying the thread across CI costs more than
        // a new session, which also starts from a compact context.
        // A confirmed interruption gets another attempt in the same round.
        // The budget plugin warns early enough to checkpoint before expensive context compaction.
        // Full CI can take twenty minutes. Even short suites stay outside sessions because coders
        // repeatedly ran everything when given discretion.
        const coded = yield* persist(
          `coder-${round}`,
          (name, more, correction) => session({
            name, more, correction, role: `coder r${round}`, model: CODER, timeout: CODER_TIMEOUT,
            returns: coderResult(input.epic && { ...input.epic, gaps }, board), prompt: prompts.coder,
            context: { ...told(round, board), provider: prompts[provider].trim(), helper, returned },
            expected: round === 1 && !more && !inherited ? input.epic?.head : undefined,
          }),
          stuckOf(`the coder of round ${round}`),
        );
        if (coded === null) return yield* end(`the owner ended the run or withdrew the question when the coder of round ${round} gave no result`, setup);
        const c = coded.value;
        history.push(coderEntry(round, c));
        // Only this loop can withdraw its outgoing requests with an empty declaration.
        if (input.epic && (c.requests.length || c.answers?.length || board.some((q) => q.from === input.epic.repo)))
          yield* step(
            `board-save-${round}`,
            { returns: S.String },
            Effect.as(declare(input.epic.id, input.epic.repo, c.requests, c.answers ?? [], board), declaredText(c.requests, c.answers ?? [])),
          );
        gaps = [];
        yield* keep(`coder-${round}`);
        yield* learn(coded.name, c.observations, coded.lookup);
        if (c.status === "blocked") {
          if (yield* answered(`owner-coder-${round}`, round, "the coder", c.question)) continue;
          return yield* end("the owner ended the run", setup);
        }

        const cycle = yield* ciPhase(ci, round, c, { input, setup, budgets, fixed: ciCommand, ciCycles, logs, evidence, keep, retitle });
        if (cycle.returned) returned = cycle.returned;
        if (cycle.outcome === "stopped") return yield* end(cycle.reason, setup);
        if (cycle.outcome === "exhausted") return yield* exhausted("CI");
        if (cycle.outcome === "stalled") return yield* stalled(cycle.why);
        if (cycle.outcome === "again") continue;
        const { ciRun } = cycle;

        // The board after the coder: the reviewer sees its answers, and a neighbour's request without one stops the pass.
        const asked = input.epic ? (yield* step(`board-gate-${round}`, { returns: Seen, retry: READ_RETRY }, seenBy(input.epic.id, input.epic.repo))).rows : [];
        const open = input.epic ? unanswered(asked, input.epic.repo) : [];
        if (open.length) {
          returned = `Answer the requests of other repositories before review: ${open.map((q) => q.id).join(", ")}.`;
          if (replyCycle === ci.tested) return yield* exhausted("reply");
          replyCycle = ci.tested;
          ci.green = ciRun;
          continue;
        }
        const comparison = c.comparison && (yield* step.try(`comparison-${round}`, { returns: Comparison, retry: READ_RETRY },
          inspectPair(folderFor(run.id, round), c.comparison, setup.base, ...testedHeads(ciRun))));
        if (comparison?.outcome === "failed") {
          if (comparisonCycle === ci.tested) return yield* stalled(`Invalid evidence twice. Inspect comparison-${round} in T3`);
          comparisonCycle = ci.tested;
          ci.green = ciRun;
          returned = `Replace the unusable comparison before review. ${comparison.reason}`;
          continue;
        }
        reviewed++;
        yield* retitle();
        const earlier = evidence.slice(0, -1).join("\n\n");
        const context = told(round, asked, evidence.at(-1) + (earlier ? `\n\n## Earlier cycles, each on its own revision\n\n${earlier}` : ""));
        context.comparison = comparison ? pairText(comparison.value) : "(none)";
        const reviewing = (first) => persist(
          first,
          (name, more, correction) => session({
            name, more, correction, role: `review ${reviewed}/${reviews}`, model: REVIEWER, timeout: REVIEWER_TIMEOUT,
            returns: ReviewResult, prompt: prompts.reviewer, context, expected: ciRun.head,
          }),
          stuckOf(`the reviewer of round ${round}`),
        );
        let review = yield* reviewing(`reviewer-${round}`);
        // An invalid reply that T3's correction in the same thread did not mend gets one new session on the same
        // tested commit before the run gives up.
        if (review?.outcome === "invalid") review = yield* reviewing(`reviewer-${round}-fresh`);
        if (review === null) return yield* end(`the owner ended the run or withdrew the question when the reviewer of round ${round} gave no result`, setup);
        if (review.outcome === "invalid")
          return yield* end(`not passed: review ${reviewed} gave no valid result after correction (see ${review.name})`, setup);
        const r = review.value;
        score = r.score;
        blocking = weighing(r.findings, "blocking");
        history.push(reviewEntry(round, r));
        yield* keep(`review-${round}`);
        yield* learn(review.name, r.observations, review.lookup);

        const now = yield* step(`tree-${round}`, { returns: Tree }, tree(setup.worktree));
        // The score is the owner's quick measure of where the work stands. It does not decide the pass: blocking
        // findings do.
        const short = [
          blocking.length > 0 && "the review holds blocking findings",
          comparison && !r.publishComparison && "the reviewer did not approve this comparison for publication",
          now.branch !== setup.branch && `expected ${setup.branch}, found ${now.branch}`,
          now.head !== ciRun.head && `HEAD moved after the CI ran (${ciRun.head} to ${now.head})`,
          now.dirty > 0 && `${now.dirty} paths are not committed`,
        ].filter(Boolean);
        yield* retitle();
        if (!short.length) {
          return yield* end(progress(), setup, { coded, review, ciRun, comparison: comparison?.value }, { ciCycles: ci.tested, reviews: reviewed });
        }
        returned = `Review ${reviewed} sent the work back: ${short.join("; ")}. Its blocking items come first.`;
        if (reviewed === reviews) return yield* exhausted("review");
        if (ci.tested === ciCycles) return yield* exhausted("CI");
      }
    }),
);
