// The loops of an epic: a wave of review-loop runs, one per repository, the owner asked about those that did not
// pass, and the board of requests settled.
import { FAN_OUT } from "../engine/slots.mjs";
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";
import { bullets } from "../engine/text.mjs";
import { keepPair } from "../evidence/comparison.mjs";
import { Board, board, unanswered, unseen } from "../loop/board.mjs";
import { Tree } from "../git/tree.mjs";
import { Kept, keptKey } from "../loop/continue.mjs";
import { LoopResult } from "../loop/schemas.mjs";
import { lawsChanged, PLATFORM } from "../project/platform.mjs";
import { leftByChild, stillAsLeft } from "../runs/checkouts.mjs";
import { asLeft, onBranch } from "../runs/ownership.mjs";
import { childResult, loopLimits, loopPassed } from "../runs/results.mjs";
import { launch, LOOP, wavePoll } from "../runs/runs.mjs";
import { begunFor } from "../sessions/brief.mjs";
import { keepPlanAnswer, RECONCILES, treeOf } from "./schema.mjs";
import { withProviders } from "./text.mjs";

const { title } = T3;
const S = Schema;

// How an epic ends once its loops and its board are settled, its disposition and outcome: a loop that did not pass
// (`failed`) holds it back, as does a missing or unseen answer.
export const verdictOf = (failed, rows) => {
  const stray = rows.filter((q) => !q.answer);
  const idle = rows.filter((q) => q.answer && !q.seen);
  const why = [
    failed.length > 0 && `the loops of ${failed.join(", ")} did not pass`,
    stray.length > 0 && `requests are left without an answer: ${stray.map((q) => `${q.from} to ${q.to} (${q.id})`).join(", ")}`,
    idle.length > 0 && `answers are left unseen: ${idle.map((q) => `${q.from} from ${q.to} (${q.id})`).join(", ")}`,
  ].filter(Boolean);
  return why.length === 0 ? ["passed", "the loops passed"] : ["failed", why.join("; ")];
};

// The laws each repository works under are those the plan was made and approved under.
export const CHANGED_LAWS = "The shared laws changed after the plan was approved. Start a new epic to plan and review the work under the new laws.";

export const loopsOf = (ctx) => {
    const { input, run, refs, id, branch, issue, headline, plan, planned, repos, places, last, tickets, working, owner, log, end, endIfClosed } = ctx;
    const platform = places[PLATFORM].path;
    // Seams use the accepted plan. Later waves may take committed changes from the platform's own loop.
    const heads = ctx.heads = Object.fromEntries(working.map((repo) => [repo, repo === PLATFORM ? planned : places[repo].base]));
    // A wave of loops, in parallel: `tasks` gives each repository its task, a follow-up to its last loop when it had one.
    const wave = (tag, tasks, { more = false, gaps = {} } = {}) =>
      Effect.gen(function* () {
        // The child verifies ownership and ancestry before a coder can touch unfinished work.
        const recovery = more && Object.hasOwn(tasks, PLATFORM);
        const recorded = last[PLATFORM]?.left;
        const place = treeOf(ctx, PLATFORM);
        // A coder can have left it on another branch, where no loop can go on.
        const there = recorded ? Effect.flatMap(stillAsLeft(run.id, place, recorded), (now) => recovery ? Effect.succeed(now) : onBranch({ ...place, clean: true }, now.head))
          : onBranch({ ...place, clean: true }, heads[PLATFORM] ?? planned);
        const changed = yield* step.try(`laws-${tag}`, { returns: S.Boolean, retry: READ_RETRY, asks: true },
          Effect.flatMap(recorded?.dirty ? there : asLeft(run.id, there), ({ head }) =>
            tryPromise(() => lawsChanged(platform, planned, head))));
        if (changed.outcome === "failed") return yield* end(changed.reason);
        if (changed.value) return yield* end(CHANGED_LAWS);
        yield* endIfClosed(`open-${tag}`);
        yield* title(`loops ${tag} · ${Object.keys(tasks).join(", ")} · ${headline}`);
        const parent = { run: run.id, tag: input.parent?.tag ?? branch };
        const prefix = `${run.id}/${tag}/`;
        const started = yield* Effect.all(
          Object.entries(tasks).map(([repo, task]) =>
            Effect.gen(function* () {
              // A loop cut off before setup never saved its task. Replay that input, including
              // unanswered follow-ups, until a new snapshot takes over.
              const path = `loop/${tag}/${repo}`;
              const before = last[repo];
              const kept = before && (yield* step(
                `${path}/snapshot`,
                { returns: S.Boolean, retry: READ_RETRY },
                Effect.map(T3.store.entry(keptKey(before.runId), Kept).get, Option.isSome),
              ));
              const source = kept ? { continue: before.runId } : before?.source ?? {
                base: places[repo].base, task,
                ...(input.begun && { begun: begunFor(input.begun, withProviders(repo, plan.seams)) }),
              };
              const next = before && task ? {
                ...source, followUps: [...(source.followUps ?? []), { source: more ? "owner" : "epic", text: task }],
              } : source;
              const pending = kept ? [] : gaps[repo] ?? before?.gaps ?? [];
              const { begun, followUps, ...work } = next;
              const wait = yield* launch(parent, path, LOOP, prefix + repo, {
                project: repos[repo].path,
                worktree: places[repo].path,
                ...work,
                ...loopLimits(input),
                ...(tickets[repo] ?? issue ? { issue: tickets[repo] ?? issue } : {}),
                ...(input.thread && { thread: input.thread }),
                parent: {
                  branch, ...(!next.continue && { head: heads[repo] }),
                  ...(places[repo].creator && { lender: places[repo].creator }),
                  ...(refs[repo] && { refs: refs[repo] }), ...(begun && { begun }), ...(followUps && { followUps }),
                  epic: { id, repo, working, platform, gaps: pending },
                },
              });
              return { repo, path, wait, source: next, gaps: pending, lent: before?.left ?? { branch, head: heads[repo], dirty: 0 } };
            }),
          ),
          { concurrency: FAN_OUT },
        );
        const poll = started.length > 1 ? yield* wavePoll(parent, prefix) : null;
        yield* Effect.all(started.map(({ repo, path, wait, source, gaps, lent }) => Effect.gen(function* () {
          const ran = yield* wait(poll);
          const result = yield* step(`${path}/result`, { returns: S.NullOr(LoopResult), retry: READ_RETRY },
            childResult(ran, run.id, LoopResult, branch, places[repo].path));
          // A cancelled loop has no result. Whoever changed its worktree since then has to answer before the epic goes on with that.
          const left = result?.left ?? (yield* step(`${path}/left`, { returns: Tree, retry: READ_RETRY }, leftByChild(run.id, ran.runId, treeOf(ctx, repo), lent)));
          last[repo] = { ...ran, result: keepPair(last[repo]?.result, result), left, source, gaps };
        })), { concurrency: "unbounded" });
        const lines = Object.keys(tasks).map((repo) => {
          const { result, outcome, runId } = last[repo];
          return `- \`${repo}\` (${runId}): ${result?.disposition ?? outcome} ${result?.head ?? "without a revision"}`;
        });
        log.push(`# The loops of ${tag}\n\n${lines.join("\n\n")}`);
        return Object.keys(tasks).filter((repo) => !loopPassed(last[repo].result));
      });
    // Loops that did not pass: the owner says whether the epic goes on without them. False when they end it.
    const settle = (tag, failed) =>
      Effect.gen(function* () {
        let open = failed;
        for (let n = 1; open.length > 0; n++) {
          const answer = yield* owner({
            title: "Loops of an epic did not pass",
            kind: "work",
            decide: `Give ${open.map((repo) => `\`${repo}\``).join(", ")} more rounds, go on with the work as it is, or end the epic?`,
            why: "the loops of these repositories ended, and no review of their work passed.",
            facts: [
              `## How each ended\n\n${bullets(open.map((repo) => `\`${repo}\`: ${last[repo].result?.outcome ?? last[repo].outcome}.`))}`,
              ...open.map((repo) => last[repo].result?.summary && `## What \`${repo}\` has and lacks\n\n${last[repo].result.summary}`),
            ],
            choices: [
              { value: "more", description: "More rounds for them; a reason goes to their coders as your follow-up." },
              { value: "go on", description: "Go on as they are. The epic ends as failed if they still have not passed." },
              { value: "stop", description: "End the run. The branches keep the work." },
            ],
          });
          const choice = Option.isSome(answer) ? answer.value.choice : "go on";
          const reason = Option.getOrNull(answer)?.reason?.trim();
          // An epic that goes on after this one needs what the owner said at its end.
          if (reason && choice !== "more") yield* step(`${tag}-word-${n}`, { returns: S.Void }, keepPlanAnswer(run.id,
            `- the owner, asked about the loops of ${open.join(", ")} that did not pass, chose "${choice}": ${reason}`));
          if (choice === "stop") return false;
          if (choice === "go on") return true;
          open = yield* wave(
            `${tag}-more-${n}`,
            Object.fromEntries(open.map((repo) => [repo, reason || undefined])),
            { more: true },
          );
        }
        return true;
      });
    // The board of requests, settled: the loops that owe an answer first, then those with an answer to act on. Null when the owner ends the epic
    // over one of these loops.
    const reconcile = (tag) =>
      Effect.gen(function* () {
        // Only loops change the board. Journal what remains after each wave and reuse it for the verdict.
        const after = (name) => step(`board-${name}`, { returns: Board, retry: READ_RETRY },
          Effect.map(board(id), (rows) => rows.filter((q) => !q.answer || !q.seen)));
        const follow = (name, repos, task) => Effect.gen(function* () {
          const failed = yield* wave(name, Object.fromEntries(repos.map((repo) => [repo, task])));
          return (yield* settle(name, failed)) ? yield* after(name) : null;
        });
        let rows = yield* after(tag);
        for (let k = 1; k <= RECONCILES; k++) {
          const owing = working.filter((repo) => unanswered(rows, repo).length > 0);
          if (owing.length > 0)
            rows = yield* follow(
              `${tag}-requests-${k}`, owing,
              "Other repositories are waiting for answers to the incoming requests on the board.",
            );
          if (!rows) return null;
          const acting = working.filter((repo) => unseen(rows, repo).length > 0);
          if (acting.length > 0)
            rows = yield* follow(
              `${tag}-answers-${k}`, acting,
              "The work must account for new answers on the board, using what neighbours provided and doing without what they refused.",
            );
          if (!rows) return null;
          if (owing.length === 0 && acting.length === 0) break;
        }
        return rows;
      });
    return { heads, wave, settle, reconcile };
};
