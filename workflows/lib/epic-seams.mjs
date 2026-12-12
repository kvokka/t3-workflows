// Build the interfaces on both sides before the loops start. Only consumers may recur within a batch.
import { SEAM, SEAM_REVIEWER, QUIET, REVIEW_TIMEOUT, SESSION_TIMEOUT } from "./sessions.mjs";
import { sideText } from "./epic-text.mjs";
import { persist } from "./persist.mjs";
import { bullets, fill } from "./shell.mjs";
import { seamReview, sideResult } from "./epic-schema.mjs";

const { agent, title } = T3;

function* batches(seams) {
  let batch = [];
  for (const [i, seam] of seams.entries()) {
    const conflict = batch.some(({ provider, consumers }) =>
      provider === seam.provider || consumers.includes(seam.provider) || seam.consumers.includes(provider));
    if (batch.length && (seam.afterPrevious || conflict)) {
      yield batch;
      batch = [];
    }
    batch.push({ ...seam, number: i + 1, sides: new Map(), gaps: [], open: [], fixes: [] });
  }
  if (batch.length) yield batch;
}

const fixesFor = (s, repo) => s.fixes.filter((f) => f.repo === repo).map((f) => f.fix);
const contract = (s, repo) => {
  const fixes = fixesFor(s, repo);
  return [
    `### Seam ${s.number} · \`${s.provider}\` serves ${s.consumers.join(", ")}\n${s.need}`,
    s.sides.has(s.provider) && `Serving side in \`${s.provider}\`\n${sideText(s.sides.get(s.provider))}`,
    repo !== s.provider && s.sides.has(repo) && `Your client so far\n${sideText(s.sides.get(repo))}`,
    repo === s.provider && s.gaps.length && `Initial gaps\n${bullets(s.gaps)}`,
    fixes.length && `Review fixes for you\n${bullets(fixes)}`,
  ].filter(Boolean).join("\n\n");
};

export const seamsOf = (ctx) =>
  Effect.gen(function* () {
    const { input, run, task, headline, branch, issue, plan, repos, places, inRepo, criteria, neighbours, rulesFor, prompts, log, end } = ctx;
    yield* title(`seams · ${headline}`);
    const seams = [];
    const side = (phase, repo, group) => {
      const numbers = group.map((s) => s.number);
      const serves = group[0].provider === repo;
      const label = `${numbers.length === 1 ? "seam" : "seams"} ${numbers.join(", ")}`;
      return persist(
        `seam-${numbers[0]}-${repo}/${phase}`,
        (step, more, correction) =>
          agent.try(step, {
            ...(correction ? { thread: correction } : {
              project: repos[repo].path,
              workspace: inRepo(repo),
              model: repos[repo].coder ?? input.seam ?? SEAM,
              title: `${headline} · ${label} ${repo}`,
            }),
            timeout: SESSION_TIMEOUT,
            quiet: QUIET,
            returns: sideResult(numbers, serves),
            brief: correction ? more : fill(prompts.seam, {
              task, criteria, repo, branch,
              role: serves ? "serves" : "uses",
              contracts: group.map((s) => contract(s, repo)).join("\n\n"),
              worktree: places[repo].path,
              own: plan.repos.find((r) => r.repo === repo).task,
              neighbours: neighbours(repo),
              rules: rulesFor(repo),
              quiet: QUIET,
            }) + more,
          }),
        {
          runId: run.id,
          who: `the session of \`${repo}\` on ${label}`,
          cwd: input.root,
          issue,
          thread: input.watcher ?? input.thread,
          where: `The repository \`${repo}\` works in ${places[repo].path}, on the branch ${branch}.`,
        },
      );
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
      const results = yield* Effect.all(jobs.map(([repo, group]) => side(phase, repo, group)), { concurrency: "unbounded" });
      if (results.includes(null)) return yield* end("the owner ended the run or withdrew the question when a session of a seam gave no result");
      for (const [i, [repo, group]] of jobs.entries()) {
        const { contracts } = results[i].value;
        for (const s of group) {
          const built = contracts.find((c) => c.seam === s.number);
          s.sides.set(repo, built);
          const gaps = phase === "use" ? s.gaps : s.open;
          for (const gap of built.gaps) gaps.push(`\`${repo}\`: ${gap}`);
        }
      }
    });
    const seamReviewer = input.seamReviewer === undefined ? SEAM_REVIEWER : input.seamReviewer;
    const review = (s) => {
      const sides = [s.provider, ...s.consumers];
      return agent.try(`seam-${s.number}-review`, {
        project: repos[s.provider].path,
        workspace: inRepo(s.provider),
        model: seamReviewer,
        title: `${headline} · seam ${s.number} review`,
        timeout: REVIEW_TIMEOUT,
        quiet: QUIET,
        returns: seamReview(sides),
        brief: fill(prompts["seam-review"], {
          task, criteria,
          provider: s.provider,
          consumers: s.consumers.join(", "),
          need: s.need,
          sides: sides.map((repo) =>
            `### \`${repo}\` ${repo === s.provider ? "serves" : "uses"} it, in \`${places[repo].path}\`\n${sideText(s.sides.get(repo))}`,
          ).join("\n\n"),
          gaps: bullets(s.gaps) || "(none)",
          rules: rulesFor(...sides),
          quiet: QUIET,
        }),
      });
    };
    for (const batch of batches(plan.seams)) {
      yield* turn(batch, "serve", (s) => [s.provider]);
      yield* turn(batch, "use", (s) => s.consumers);
      yield* turn(batch, "gaps", (s) => s.gaps.length ? [s.provider] : []);
      if (seamReviewer) {
        // Separate reviews may build and test in the same consumer worktree.
        for (const s of batch) {
          const result = yield* review(s);
          if (result.outcome === "done") s.fixes = result.value.fixes;
          log.push(`# The review of the seam ${s.number}\n\n` + (result.outcome === "done"
            ? `${result.value.note}\n\n${bullets(s.fixes.map((f) => `\`${f.repo}\`: ${f.fix}`))}`
            : `(no review: ${result.reason})`));
        }
        yield* turn(batch, "fix-provider", (s) => fixesFor(s, s.provider).length ? [s.provider] : []);
        yield* turn(batch, "fix-consumer", (s) => s.consumers.filter((repo) => fixesFor(s, repo).length));
      }
      seams.push(...batch);
    }
    return seams;
  });
