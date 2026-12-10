// The loops of an epic: a wave of review-loop runs, one per repository, the owner asked about those that did not
// pass, and the board of requests settled; and the rules of the system, which each wave reads again.
import { child } from "./persist.mjs";
import { Board, board, unanswered, unseen } from "./requests.mjs";
import { LoopResult, resultOf } from "./shell.mjs";
import { FOLLOW_ROUNDS, LOOP, RECONCILES } from "./epic-schema.mjs";
import { SystemRules, rulesOf, rulesText } from "./epic-rules.mjs";

const { step, title } = T3;
const S = Schema;

// How an epic ends once its loops and its board are settled, its disposition and outcome: a loop that did not pass
// (`failed`) holds it back, and so does a request without an answer.
export const verdictOf = (failed, rows) => {
  const stray = rows.filter((q) => !q.answer);
  const why = [
    failed.length > 0 && `the loops of ${failed.join(", ")} did not pass`,
    stray.length > 0 && `requests are left without an answer: ${stray.map((q) => `${q.from} to ${q.to} (${q.id})`).join(", ")}`,
  ].filter(Boolean);
  return why.length === 0 ? ["passed", "the loops passed"] : ["failed", why.join("; ")];
};

export const loopsOf = (ctx) =>
  Effect.gen(function* () {
    const { input, run, id, branch, issue, headline, plan, repos, places, last, tickets, working, owner, log, end } = ctx;
    // The rules as the plan left the root; each wave reads them again, with what was committed there since.
    // Rules that cannot be read (a topic without its line `When:`) end the run with that reason.
    const readRules = (name) =>
      Effect.flatMap(step.try(name, { returns: SystemRules }, rulesOf(places.root.path)), (read) =>
        read.outcome === "done" ? Effect.succeed(read.value) : end(read.reason),
      );
    let rules = yield* readRules("rules");
    const givenTo = (...names) => [...new Set(plan.repos.filter((r) => names.includes(r.repo)).flatMap((r) => r.rules))];
    const rulesFor = (...names) => rulesText(rules, givenTo(...names), places.root.path);
    // A wave of loops, in parallel: `tasks` gives each repository its task, a follow-up to its last loop when it had one.
    const wave = (tag, tasks, rounds) =>
      Effect.gen(function* () {
        rules = yield* readRules(`rules-${tag}`);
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
    return { rulesFor, wave, settle, reconcile };
  });
