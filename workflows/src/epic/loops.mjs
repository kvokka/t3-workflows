// The loops of an epic: a wave of review-loop runs, one per repository, the owner asked about those that did not
// pass, and the board of requests settled; and the rules of the system, which each wave reads again.
import { Board, board, unanswered, unseen } from "../loop/board.mjs";
import { LoopResult, loopLimits, loopPassed, childResult } from "../runs/results.mjs";
import { bullets } from "../sessions/prompts.mjs";
import { LOOP, launch, wavePoll } from "../runs/runs.mjs";
import { tree } from "../engine/shell.mjs";
import { FAN_OUT } from "../engine/slots.mjs";
import { begunFor } from "../sessions/brief.mjs";
import { keepPair } from "../evidence/comparison.mjs";
import { withProviders } from "./text.mjs";
import { RECONCILES } from "./schema.mjs";
import { CHANGED_RULES, WaveRules, waveRules, withOverview, snapshotOf, rootAt, rulesStamp, rulesText, manualChecks } from "./rules.mjs";
import { Kept, keptKey } from "../loop/continue.mjs";
import { READ_RETRY, step } from "../engine/step.mjs";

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

export const loopsOf = (ctx) =>
  Effect.gen(function* () {
    const { input, run, id, branch, issue, headline, plan, snapshot, repos, places, last, tickets, working, owner, log, end } = ctx;
    // Seams use the accepted plan. Later waves may take committed changes from root work.
    const heads = Object.fromEntries(working.map((repo) => [repo, repo === "root" ? snapshot.head : places[repo].base]));
    let accepted = snapshot;
    const stamp = rulesStamp(snapshot.rules);
    yield* step("rules", { returns: S.String, retry: READ_RETRY }, rootAt(places.root.path, branch, snapshot.head));
    const rulesFor = (names, writing = false) => {
      const topics = plan.repos.filter((r) => names.includes(r.repo)).flatMap((r) => r.rules);
      const text = rulesText(accepted.rules, topics, places.root.path, accepted.head);
      if (!writing || names[0] === "root") return text;
      return text + "\n\n" + manualChecks(places.root.path, accepted.head);
    };
    // A wave of loops, in parallel: `tasks` gives each repository its task, a follow-up to its last loop when it had one.
    const wave = (tag, tasks, { more = false, gaps = {} } = {}) =>
      Effect.gen(function* () {
        const expected = last.root ? last.root.result?.head : heads.root ?? snapshot.head;
        // The child verifies ownership and ancestry in placeOf before a coder can touch unfinished work.
        const recovery = more && Object.hasOwn(tasks, "root");
        const read = yield* step.try(`rules-${tag}`, { returns: WaveRules, retry: READ_RETRY }, Effect.gen(function* () {
          if (recovery) {
            const at = yield* tree(places.root.path);
            if (at.branch !== branch || (expected && expected !== at.head))
              return yield* Effect.fail(new Error(`Cannot resume root on ${branch} at ${expected ?? "its last commit"}, found ${at.branch} at ${at.head}`));
            if (at.dirty) return { head: accepted.head, stamp };
          }
          return waveRules(accepted, yield* snapshotOf(places.root.path, branch, expected));
        }));
        if (read.outcome === "failed") return yield* end(read.reason);
        if (read.value.stamp !== stamp) return yield* end(CHANGED_RULES);
        accepted = withOverview(accepted, read.value);
        const rootHead = accepted.head;
        yield* title(`loops ${tag} · ${Object.keys(tasks).join(", ")} · ${headline}`);
        const parent = { run: run.id, tag: input.waited?.tag ?? branch };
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
              const wait = yield* launch(parent, path, LOOP, prefix + repo, {
                project: repos[repo].path,
                worktree: places[repo].path,
                epic: { id, repo, working, rules: rulesFor([repo]), rulesRoot: places.root.path, rootHead, rulesStamp: stamp, gaps: pending,
                  ...(!next.continue && { head: heads[repo] }) },
                ...next,
                ...loopLimits(input),
                ...(tickets[repo] ?? issue ? { issue: tickets[repo] ?? issue } : {}),
                ...(input.watcher ?? input.thread ? { watcher: input.watcher ?? input.thread } : {}),
              });
              return { repo, path, wait, source: next, gaps: pending };
            }),
          ),
          { concurrency: FAN_OUT },
        );
        const poll = started.length > 1 ? yield* wavePoll(parent, prefix) : null;
        yield* Effect.all(started.map(({ repo, path, wait, source, gaps }) => Effect.gen(function* () {
          const ran = yield* wait(poll);
          const result = yield* step(`${path}/result`, { returns: S.NullOr(LoopResult), retry: READ_RETRY },
            childResult(ran, LoopResult, branch, places[repo].path));
          last[repo] = { ...ran, result: keepPair(last[repo]?.result, result), source, gaps };
        })), { concurrency: "unbounded" });
        const lines = Object.keys(tasks).map((repo) => {
          const { result, outcome, runId } = last[repo];
          return `- \`${repo}\` (${runId}): ${result?.disposition ?? outcome} ${result?.head ?? "without a revision"}`;
        });
        log.push(`# The loops of ${tag}\n\n${lines.join("\n\n")}`);
        return Object.keys(tasks).filter((repo) => !loopPassed(last[repo].result));
      });
    // Loops that did not pass: the owner says whether the epic goes on without them.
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
          if (choice === "stop") return false;
          if (choice === "go on") return true;
          const reason = answer.value.reason?.trim();
          open = yield* wave(
            `${tag}-more-${n}`,
            Object.fromEntries(open.map((repo) => [repo, reason || undefined])),
            { more: true },
          );
        }
        return true;
      });
    // The board of requests, settled: the loops that owe an answer first, then those with an answer to act on.
    const reconcile = (tag) =>
      Effect.gen(function* () {
        // Only loops change the board. Journal what remains after each wave and reuse it for the verdict.
        const after = (name) => step(`board-${name}`, { returns: Board, retry: READ_RETRY },
          Effect.map(board(id), (rows) => rows.filter((q) => !q.answer || !q.seen)));
        const follow = (name, repos, task) =>
          Effect.andThen(wave(name, Object.fromEntries(repos.map((repo) => [repo, task]))), after(name));
        let rows = yield* after(tag);
        for (let k = 1; k <= RECONCILES; k++) {
          const owing = working.filter((repo) => unanswered(rows, repo).length > 0);
          if (owing.length > 0)
            rows = yield* follow(
              `${tag}-requests-${k}`, owing,
              "Other repositories are waiting for answers to the incoming requests on the board.",
            );
          const acting = working.filter((repo) => unseen(rows, repo).length > 0);
          if (acting.length > 0)
            rows = yield* follow(
              `${tag}-answers-${k}`, acting,
              "The work must account for new answers on the board, using what neighbours provided and doing without what they refused.",
            );
          if (owing.length === 0 && acting.length === 0) break;
        }
        return rows;
      });
    return { rulesFor, heads, wave, settle, reconcile };
  });
