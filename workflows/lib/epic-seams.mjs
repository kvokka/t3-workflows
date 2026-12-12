// The seams of an epic: each interface between repositories built before the loops, the serving side before the using
// ones, and reviewed once on all sides.
import { SEAM, SEAM_REVIEWER, QUIET, REVIEW_TIMEOUT, SESSION_TIMEOUT } from "./sessions.mjs";
import { seamFiles } from "./epic-text.mjs";
import { persist } from "./persist.mjs";
import { bullets, fill } from "./shell.mjs";
import { SeamReview, Side } from "./epic-schema.mjs";

const { agent, title } = T3;

// The seams as built, each with what its users lacked at first (`gaps`) and what they still lack after its review (`open`).
export const seamsOf = (ctx) =>
  Effect.gen(function* () {
    const { input, run, task, headline, branch, issue, plan, repos, places, inRepo, criteria, neighbours, rulesFor, prompts, log, end } = ctx;
    // The seams, one after another: a repository may serve one and use another.
    yield* title(`seams · ${headline}`);
    const seams = [];
    // One turn of a seam: its sessions in parallel, and what each returned. Once all are over, one the owner ended ends
    // the epic.
    const turn = (sessions) =>
      Effect.flatMap(Effect.all(sessions, { concurrency: "unbounded" }), (done) =>
        done.includes(null) ? end("the owner ended the run or withdrew the question when a session of a seam gave no result") : Effect.succeed(done.map((d) => d.value)),
      );
    for (const [i, seam] of plan.seams.entries()) {
      const side = (name, repo, role, extra) =>
        persist(
          `seam-${i + 1}-${name}`,
          (step, more, correction) =>
            agent.try(step, {
              ...(correction ? { thread: correction } : {
                project: repos[repo].path,
                workspace: inRepo(repo),
                model: repos[repo].coder ?? input.seam ?? SEAM,
                title: `${headline} · seam ${i + 1} ${repo}`,
              }),
              timeout: SESSION_TIMEOUT,
              quiet: QUIET,
              returns: Side,
              brief: correction ? more :
                fill(prompts.seam, {
                  task,
                  criteria,
                  repo,
                  role,
                  worktree: places[repo].path,
                  branch,
                  provider: seam.provider,
                  consumers: seam.consumers.join(", "),
                  need: seam.need,
                  own: plan.repos.find((r) => r.repo === repo).task,
                  neighbours: neighbours(repo),
                  rules: rulesFor(repo),
                  quiet: QUIET,
                  review: "(none)",
                  ...extra,
                }) + more,
            }),
          {
            runId: run.id,
            who: `the session of \`${repo}\` on the seam ${i + 1}`,
            cwd: input.root,
            issue,
            thread: input.watcher ?? input.thread,
            where: `The repository \`${repo}\` works in ${places[repo].path}, on the branch ${branch}.`,
          },
        );
      const [first] = yield* turn([
        side("provider", seam.provider, "serves", { served: "(nothing yet: you go first)", gaps: "(none: this is the first pass)" }),
      ]);
      const served = (s) => `${s.summary}\n\nIts files, in the worktree of \`${seam.provider}\`:\n${seamFiles(s.files)}`;
      // What the sessions of `users` lack, each under its repository's name.
      const lacked = (users, sides) => sides.flatMap((u, n) => u.gaps.map((gap) => `\`${users[n]}\`: ${gap}`));
      const used = yield* turn(
        seam.consumers.map((repo) => side(`consumer-${repo}`, repo, "uses", { served: served(first), gaps: "(none: you report them)" })),
      );
      const gaps = lacked(seam.consumers, used);
      const [final] =
        gaps.length === 0 ? [first] : yield* turn([side("provider-gaps", seam.provider, "serves", { served: served(first), gaps: bullets(gaps) })]);
      // One review of the seam as built, on both sides; a side it finds wanting fixes it, the serving side first.
      let built = final;
      let open = [];
      const seamReviewer = input.seamReviewer === undefined ? SEAM_REVIEWER : input.seamReviewer;
      if (seamReviewer) {
        const sides = [seam.provider, ...seam.consumers];
        const checked = yield* agent.try(`seam-${i + 1}-review`, {
          project: repos[seam.provider].path,
          workspace: inRepo(seam.provider),
          model: seamReviewer,
          title: `${headline} · seam ${i + 1} review`,
          timeout: REVIEW_TIMEOUT,
          quiet: QUIET,
          returns: SeamReview,
          brief: fill(prompts["seam-review"], {
            task,
            criteria,
            provider: seam.provider,
            consumers: seam.consumers.join(", "),
            need: seam.need,
            sides: [
              `### \`${seam.provider}\` serves it, in \`${places[seam.provider].path}\`\n${served(final)}`,
              ...used.map(
                (u, n) =>
                  `### \`${seam.consumers[n]}\` uses it, in \`${places[seam.consumers[n]].path}\`\n${u.summary}\n\n` +
                  `Its files:\n${seamFiles(u.files)}`,
              ),
            ].join("\n\n"),
            gaps: bullets(gaps) || "(none)",
            rules: rulesFor(...sides),
            quiet: QUIET,
          }),
        });
        const fixes = checked.outcome === "done" ? checked.value.fixes.filter((f) => sides.includes(f.repo)) : [];
        const fixesOf = (repo) => bullets(fixes.filter((f) => f.repo === repo).map((f) => f.fix));
        if (fixes.some((f) => f.repo === seam.provider))
          [built] = yield* turn([
            side("provider-review", seam.provider, "serves", {
              served: served(final),
              gaps: "(none: the review below is what is left)",
              review: fixesOf(seam.provider),
            }),
          ]);
        const fixing = seam.consumers.filter((repo) => fixes.some((f) => f.repo === repo));
        const fixed = yield* turn(
          fixing.map((repo) =>
            side(`consumer-review-${repo}`, repo, "uses", { served: served(built), gaps: "(none: you report them)", review: fixesOf(repo) }),
          ),
        );
        open = lacked(fixing, fixed);
        log.push(
          `# The review of the seam ${i + 1}\n\n${checked.outcome === "done" ? `${checked.value.note}\n\n${bullets(fixes.map((f) => `\`${f.repo}\`: ${f.fix}`))}` : `(no review: ${checked.reason})`}`,
        );
      }
      seams.push({ ...seam, summary: built.summary, files: built.files, gaps, open });
    }
    return seams;
  });
