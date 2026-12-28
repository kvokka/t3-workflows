// Build the interfaces on both sides before the loops start. Only consumers may recur within a batch.
import { FAN_OUT } from "../engine/slots.mjs";
import { READ_RETRY, step, withAdvice } from "../engine/step.mjs";
import { bullets, fill } from "../engine/text.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { sessionsIn } from "../project/principles.mjs";
import { noted } from "../runs/checkouts.mjs";
import { ancestor, asRecorded, onBranch } from "../runs/ownership.mjs";
import { EPIC } from "../runs/runs.mjs";
import { attempt, commitsOf, takeOver } from "../sessions/brief.mjs";
import { QUIET, REVIEW_TIMEOUT, SESSION_TIMEOUT } from "../sessions/limits.mjs";
import { checkTurn, oneShot, persist } from "../sessions/persist.mjs";
import { presetOf } from "../settings/roles.mjs";
import { sessionOf } from "../settings/run.mjs";
import { hasOpenGaps, planAnswersOf, seamReview, sideResult, treeOf } from "./schema.mjs";
import { sideText, taskFor, withProviders } from "./text.mjs";

const { title } = T3;
const REVIEW_CONCURRENCY = 2;

function* batches(seams) {
  let batch = [];
  for (const [i, seam] of seams.entries()) {
    const conflict = batch.some(({ provider, consumers }) =>
      provider === seam.provider || consumers.includes(seam.provider) || seam.consumers.includes(provider));
    if (batch.length && (seam.afterPrevious || conflict)) {
      yield batch;
      batch = [];
    }
    batch.push({ ...seam, number: i + 1, sides: new Map(), gaps: [], fixes: [] });
  }
  if (batch.length) yield batch;
}

const fixesFor = (s, repo) => s.fixes.filter((f) => f.repo === repo).map((f) => f.fix);
const contract = (s, repo) => {
  const fixes = fixesFor(s, repo);
  const client = repo !== s.provider && s.sides.get(repo);
  return [
    `### Seam ${s.number} · \`${s.provider}\` serves ${s.consumers.join(", ")}\n${s.need}`,
    s.sides.has(s.provider) && `Serving side in \`${s.provider}\`\n${sideText(s.sides.get(s.provider))}`,
    client && `Your client so far\n${sideText(client)}`,
    client && client.gaps.length && `Your open gaps\n${bullets(client.gaps)}`,
    repo === s.provider && s.gaps.length && `Initial gaps\n${bullets(s.gaps)}`,
    fixes.length && `Review fixes for you\n${bullets(fixes)}`,
  ].filter(Boolean).join("\n\n");
};

// Beside the run's context: the commit each repository stands at, and the criteria and neighbours of a brief.
export const seamsOf = (ctx, { heads, criteria, neighbours }) =>
  Effect.gen(function* () {
    const { input, run, settings, refs, headline, branch, issue, plan, repos, places, inRepo, prompts, log, end } = ctx;
    yield* title(`seams · ${headline}`);
    const seams = [];
    const side = (phase, repo, group) => {
      const recoverWork = input.begun && (phase === "serve" || phase === "use") && !seams.some((s) => s.sides.has(repo));
      const previous = new Map(group.map((s) => [s.number, s.sides.get(repo)?.gaps]));
      const numbers = [...previous.keys()];
      const serves = group[0].provider === repo;
      const work = phase === "gaps"
        ? "Address the reported gaps in your interface. Explain any you cannot meet in `summary`."
        : phase.startsWith("fix-")
          ? "Fix only the review findings listed for your side. Explain any you decline in `summary`."
          : prompts[`seam-${phase}`].trim();
      const label = `${numbers.length === 1 ? "seam" : "seams"} ${numbers.join(", ")}`;
      const name = `seam-${numbers[0]}-${repo}/${phase}`;
      // Each phase of a seam gets a new session, never the thread of the phase before. That thread would carry the
      // earlier phases' context and outlive the prompt cache between phases, which costs more than a full brief.
      const start = (step, more, correction, since) =>
        attempt(run.id, step, {
          next: sessionsIn(settings, presetOf, { ...input, workflow: EPIC, member: repo !== PLATFORM }),
          ...(correction ? { thread: correction } : {
            project: repos[repo].path,
            workspace: inRepo(repo),
            ...sessionOf(settings, "seam"), refs: refs[repo],
            title: `${headline} · ${label} ${repo}`,
          }),
          checkout: { ...treeOf(ctx, repo), at: { head: heads[repo], dirty: 0 }, since },
          timeout: SESSION_TIMEOUT,
          quiet: QUIET,
          returns: sideResult(previous, serves),
          brief: correction ? more : fill(prompts.seam, {
            task: taskFor(ctx, withProviders(repo, group)), criteria, repo, branch,
            role: serves ? "serves" : "uses",
            work: recoverWork ? takeOver + "\n\n" + work : work,
            gaps: serves ? "" : [
              "- In `gaps`, list only what you still need from the provider, one checkable item per line. Give [] if none.",
              hasOpenGaps(previous) && "  Repeat each open gap verbatim or put its exact text in `resolved[].gap` with a `reason` citing the code that covers it or explaining why the need is gone.",
            ].filter(Boolean).join("\n"),
            contracts: group.map((s) => contract(s, repo)).join("\n\n"),
            worktree: places[repo].path,
            own: plan.repos.find((r) => r.repo === repo).task,
            neighbours: neighbours(repo),
            quiet: QUIET,
            commits: commitsOf(EPIC, run.id, issue),
          }) + more,
          leads: [ctx.wish],
        });
      const recover = (first) => persist(name, start, {
        runId: run.id,
        who: `the session of \`${repo}\` on ${label}`,
        cwd: input.project,
        issue,
        thread: input.thread,
        where: `The repository \`${repo}\` works in ${places[repo].path}, on the branch ${branch}.`,
        heard: (at, word) => step(`${at}/kept`, { returns: Schema.Void }, planAnswersOf(run.id).keep(at, `- the owner, after a session of \`${repo}\` on ${label} gave no result: ${word}`)),
      }, first);
      return { name, first: start(name, ""), recover };
    };
    // One writer per repository. Wait for all writers before stopping or exposing the results to the next phase.
    const turn = (batch, phase, assigned) => Effect.gen(function* () {
      const groups = new Map();
      for (const s of batch) {
        for (const repo of assigned(s)) {
          if (!groups.has(repo)) groups.set(repo, []);
          groups.get(repo).push(s);
        }
      }
      const jobs = [...groups];
      if (jobs.length) yield* ctx.endIfClosed(`open-seam-${batch[0].number}-${phase}`);
      // An owner question on a failed turn must not occupy a slot needed by a fresh writer.
      const turns = jobs.map(([repo, group]) => side(phase, repo, group));
      const results = yield* Effect.all(turns.map((turn) => turn.first), { concurrency: FAN_OUT });
      for (const [i, turn] of turns.entries()) {
        const first = results[i];
        if (first.outcome === "done") continue;
        results[i] = yield* turn.recover(first);
        if (!results[i]) {
          for (let j = i + 1; j < turns.length; j++) yield* checkTurn(turns[j].name, results[j]);
          return yield* end("the owner ended the run or withdrew the question when a session of a seam gave no result");
        }
      }
      const commits = yield* Effect.all(jobs.map(([repo], i) => commitOf(turns[i].name, repo, results[i].left)), { concurrency: FAN_OUT });
      for (const [i, [repo, group]] of jobs.entries()) {
        heads[repo] = commits[i];
        const { contracts } = results[i].value;
        for (const s of group) {
          const built = contracts.find((c) => c.seam === s.number);
          s.sides.set(repo, { ...built, head: heads[repo] });
          if (phase === "use") for (const gap of built.gaps) s.gaps.push(`\`${repo}\`: ${gap}`);
        }
      }
    });
    // The commit that the next side reads, by what the run saw after the session `name`, whose report alone cannot establish it. No
    // other session of that side comes, so a person has to mend what it left in the way.
    const commitOf = (name, repo, left) => Effect.gen(function* () {
      const place = treeOf(ctx, repo), base = heads[repo];
      const { head, problem } = yield* step(`${name}/head`, { returns: Schema.Struct({ head: Schema.String, problem: Schema.optional(Schema.String) }), retry: READ_RETRY }, Effect.gen(function* () {
        const now = yield* asRecorded(run.id, place, left);
        const problem = now.branch !== branch ? `on ${now.branch}` : now.dirty ? `with ${now.dirty} uncommitted paths`
          : now.head !== base && !(yield* ancestor(place.worktree, base, now.head)) ? `at ${now.head}, which does not descend from ${base}` : null;
        return { head: now.head, ...(problem && { problem }) };
      }));
      if (!problem) return head;
      return yield* step(`${name}/mended`, { returns: Schema.String, retry: READ_RETRY }, Effect.mapError(
        Effect.map(Effect.tap(onBranch({ ...place, base, clean: true }), (at) => noted(run.id, place, at)), (at) => at.head),
        (cause) => withAdvice(`The session ${name} left ${place.worktree} ${problem}. ${cause.message}`, `Leave it clean on ${branch}, with that work committed there or taken out`)));
    });
    const review = (s) => {
      const sides = [s.provider, ...s.consumers];
      return oneShot(run.id, `seam-${s.number}-review`, {
        project: repos[s.provider].path,
        reads: { repo: places[s.provider].path, commit: heads[s.provider] },
        ...sessionOf(settings, "seam_reviewer"), refs: refs[s.provider],
        title: `${headline} · seam ${s.number} review`,
        timeout: REVIEW_TIMEOUT,
        quiet: QUIET,
        returns: seamReview(sides),
        brief: fill(prompts["seam-review"], {
          task: taskFor(ctx, sides), criteria,
          provider: s.provider,
          consumers: s.consumers.join(", "),
          need: s.need,
          sides: sides.map((repo) =>
            `### \`${repo}\` ${repo === s.provider ? "serves" : "uses"} it, in \`${places[repo].path}\`\n${sideText(s.sides.get(repo))}`,
          ).join("\n\n"),
          gaps: bullets(s.gaps) || "(none)",
          quiet: QUIET,
        }),
        leads: [ctx.wish],
      });
    };
    for (const batch of batches(plan.seams)) {
      yield* turn(batch, "serve", (s) => [s.provider]);
      yield* turn(batch, "use", (s) => s.consumers);
      yield* turn(batch, "gaps", (s) => s.gaps.length ? [s.provider] : []);
      if (input.seamReview !== false) {
        yield* ctx.endIfClosed(`open-seam-${batch[0].number}-review`);
        const reviews = yield* Effect.all(batch.map(review), { concurrency: REVIEW_CONCURRENCY });
        for (const [i, s] of batch.entries()) {
          const result = reviews[i];
          if (result.outcome === "done") s.fixes = result.value.fixes;
          log.push(`# The review of the seam ${s.number}\n\n` + (result.outcome === "done"
            ? `${result.value.note}\n\n${bullets(s.fixes.map((f) => `\`${f.repo}\`: ${f.fix}`))}`
            : `(no review: ${result.notice})`));
        }
        yield* turn(batch, "fix-provider", (s) => fixesFor(s, s.provider).length ? [s.provider] : []);
        yield* turn(batch, "fix-consumer", (s) => s.consumers.filter((repo) => fixesFor(s, repo).length));
      }
      seams.push(...batch);
    }
    return seams;
  });
