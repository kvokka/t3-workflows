// The loops of an epic: a wave of review-loop runs, one per repository, the owner asked about those that did not
// pass, and the board of requests settled; and the rules of the system, which each wave reads again.
import { Board, board, unanswered, unseen } from "./requests.mjs";
import { LOOP, LoopResult, bullets, child, loopLimits, loopPassed, childResult } from "./shell.mjs";
import { RECONCILES } from "./epic-schema.mjs";
import { Snapshot, snapshotOf, rootAt, rulesStamp, rulesText } from "./epic-rules.mjs";
import { Kept, keptKey } from "./review-loop-continue.mjs";
import { READ_RETRY, step } from "./step.mjs";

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
    const { input, run, id, branch, issue, headline, plan, repos, places, last, tickets, working, owner, log, end } = ctx;
    // Seams use the accepted plan. Later waves may take committed changes from root work.
    const { snapshot } = ctx;
    let rules = snapshot.rules;
    yield* step("rules", { returns: S.String, retry: READ_RETRY }, rootAt(places.root.path, branch, snapshot.head));
    const givenTo = (...names) => [...new Set(plan.repos.filter((r) => names.includes(r.repo)).flatMap((r) => r.rules))];
    const rulesFor = (...names) => rulesText(rules, givenTo(...names), places.root.path);
    // A wave of loops, in parallel: `tasks` gives each repository its task, a follow-up to its last loop when it had one.
    const wave = (tag, tasks) =>
      Effect.gen(function* () {
        const expected = working.includes("root") ? last.root?.result?.head : snapshot.head;
        const read = yield* step.try(`rules-${tag}`, { returns: Snapshot, retry: READ_RETRY }, snapshotOf(places.root.path, branch, expected));
        if (read.outcome === "failed") return yield* end(read.reason);
        rules = read.value.rules;
        const stamp = rulesStamp(rules);
        const rootHead = read.value.head;
        yield* title(`loops ${tag} · ${Object.keys(tasks).join(", ")} · ${headline}`);
        yield* Effect.all(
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
              const source = kept ? { continue: before.runId } : before?.source ?? { base: places[repo].base };
              const pending = [source.task, task].filter(Boolean).join("\n\n## The epic's follow-up\n\n");
              const next = pending ? { ...source, task: pending } : source;
              const ran = yield* child({ run: run.id, tag: input.waited?.tag ?? branch }, path, LOOP, `${run.id}/${tag}/${repo}`, {
                project: repos[repo].path,
                worktree: places[repo].path,
                epic: { id, repo, working, rules: rulesFor(repo), rulesRoot: places.root.path, rootHead, rulesStamp: stamp },
                ...next,
                ...loopLimits(input),
                ...(tickets[repo] ?? issue ? { issue: tickets[repo] ?? issue } : {}),
                ...(input.watcher ?? input.thread ? { watcher: input.watcher ?? input.thread } : {}),
              });
              const stored = yield* step(
                `${path}/result`,
                { returns: S.NullOr(LoopResult), retry: READ_RETRY },
                childResult(ran, LoopResult),
              );
              last[repo] = { ...ran, result: stored, source: next };
            }),
          ),
          { concurrency: "unbounded" },
        );
        const lines = Object.keys(tasks).map((repo) => {
          const { result, outcome, runId } = last[repo];
          return `## \`${repo}\`: ${result ? `${result.disposition} (${result.outcome})` : `the run ${runId} ${outcome} without an accepted result`}\n${result?.summary ?? ""}`;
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
              `## How each ended\n\n${bullets(open.map((repo) => `\`${repo}\`: ${last[repo].result?.outcome ?? last[repo].outcome}. Its work is in ${places[repo].path}`))}`,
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
          );
        }
        return true;
      });
    // The board of requests, settled: the loops that owe an answer first, then those with an answer to act on.
    const reconcile = (tag) =>
      Effect.gen(function* () {
        for (let k = 1; k <= RECONCILES; k++) {
          const owed = yield* step(`board-${tag}-${k}-asked`, { returns: Board, retry: READ_RETRY }, board(id));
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
            );
          const given = yield* step(`board-${tag}-${k}-answered`, { returns: Board, retry: READ_RETRY }, board(id));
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
            );
          if (owing.length === 0 && acting.length === 0) return;
        }
      });
    return { rulesFor, wave, settle, reconcile };
  });
