// Build the interfaces on both sides before the loops start. Only consumers may recur within a batch.
import { FAN_OUT } from "./parallel.mjs";
import { onBranch } from "./ownership.mjs";
import { attempt, commitsOf, takeOver } from "./brief.mjs";
import { SEAM, SEAM_REVIEWER, QUIET, REVIEW_TIMEOUT, SESSION_TIMEOUT } from "./sessions.mjs";
import { sideText, taskFor, withProviders } from "./epic-text.mjs";
import { EPIC } from "./program-keys.mjs";
import { checkTurn, oneShot, persist } from "./persist.mjs";
import { bullets, fill, showRun } from "./shell.mjs";
import { READ_RETRY, step } from "./step.mjs";
import { hasOpenGaps, seamReview, sideResult } from "./epic-schema.mjs";

const { title } = T3;
const REVIEW_CONCURRENCY = 2;
const reviewName = (s) => `seam-${s.number}-review`;

// Read actual intervals from the journal. Timing the wait here would measure replay instead.
const reviewStats = (journal, batch) => Effect.gen(function* () {
  const steps = yield* journal;
  const events = [];
  for (const s of batch) {
    const entry = steps.get(reviewName(s));
    const start = Date.parse(entry?.startedAt);
    const end = Date.parse(entry?.endedAt);
    if (!(end > start)) return yield* Effect.fail(new Error(`Missing or invalid interval for ${reviewName(s)}`));
    events.push([start, 1], [end, -1]);
  }
  // At the same instant a slot is released before it can be filled again.
  events.sort(([a, x], [b, y]) => a - b || x - y);
  let active = 0;
  let peak = 0;
  for (const [, delta] of events) {
    active += delta;
    peak = Math.max(peak, active);
  }
  return { seams: batch.map((s) => s.number), elapsedMs: events.at(-1)[0] - events[0][0], peak };
});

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

export const seamsOf = (ctx) =>
  Effect.gen(function* () {
    const { input, run, headline, branch, issue, plan, repos, places, inRepo, criteria, neighbours, rulesFor, prompts, log, end } = ctx;
    yield* title(`seams · ${headline}`);
    const seams = [];
    const { heads } = ctx;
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
      const start = (step, more, correction) =>
        attempt(run.id, step, {
          writes: true,
          ...(correction ? { thread: correction } : {
            project: repos[repo].path,
            workspace: inRepo(repo),
            model: repos[repo].coder ?? input.seam ?? SEAM,
            title: `${headline} · ${label} ${repo}`,
          }),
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
            rules: rulesFor([repo], true),
            quiet: QUIET,
            commits: commitsOf(EPIC, run.id, issue),
          }) + more,
        });
      const recover = (first) => persist(name, start, {
        runId: run.id,
        who: `the session of \`${repo}\` on ${label}`,
        cwd: input.root,
        issue,
        thread: input.watcher ?? input.thread,
        where: `The repository \`${repo}\` works in ${places[repo].path}, on the branch ${branch}.`,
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
      // An agent's report alone cannot establish which commit the next side should read.
      const commits = yield* Effect.all(jobs.map(([repo], i) =>
        step(`${turns[i].name}/head`, { returns: Schema.String, retry: READ_RETRY },
          Effect.map(onBranch({
            project: repos[repo].path, worktree: places[repo].path, branch, base: heads[repo], clean: true,
          }), (at) => at.head))), { concurrency: FAN_OUT });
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
    const seamReviewer = input.seamReviewer === undefined ? SEAM_REVIEWER : input.seamReviewer;
    const review = (s) => {
      const sides = [s.provider, ...s.consumers];
      return oneShot(run.id, reviewName(s), {
        project: repos[s.provider].path,
        workspace: inRepo(s.provider),
        model: seamReviewer,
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
          rules: rulesFor(sides),
          quiet: QUIET,
        }),
      });
    };
    const groups = [...batches(plan.seams)];
    for (const batch of groups) {
      yield* turn(batch, "serve", (s) => [s.provider]);
      yield* turn(batch, "use", (s) => s.consumers);
      yield* turn(batch, "gaps", (s) => s.gaps.length ? [s.provider] : []);
      if (seamReviewer) {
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
    // Share only a successful read. Each batch keeps its own measurement or failure on replay.
    let index;
    const journal = Effect.gen(function* () {
      return index ??= new Map((yield* showRun(run.id)).steps.map((row) => [row.name, row]));
    });
    if (seamReviewer) for (const batch of groups) {
      yield* step.try(`seam-${batch[0].number}-reviews`, {
        returns: Schema.Struct({ seams: Schema.Array(Schema.Number), elapsedMs: Schema.Number, peak: Schema.Number }),
        retry: READ_RETRY,
      }, reviewStats(journal, batch));
    }
    return seams;
  });
