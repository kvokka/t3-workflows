// The seams of an epic: each interface between repositories built before the loops, one side after another, and
// reviewed once on all sides.
import { bullets, fill } from "./shell.mjs";
import { QUIET, REVIEW_TIMEOUT, SEAM, SEAM_REVIEWER, SESSION_TIMEOUT, SeamReview, Side } from "./epic-schema.mjs";

const { agent, title } = T3;

// The seams as built, each with what its users lacked at first.
export const seamsOf = (ctx) =>
  Effect.gen(function* () {
    const { input, task, headline, branch, plan, repos, places, inRepo, criteria, neighbours, rulesFor, prompts, log } = ctx;
    // The seams, one after another: a repository may serve one and use another.
    yield* title(`seams · ${headline}`);
    const seams = [];
    for (const [i, seam] of plan.seams.entries()) {
      const side = (name, repo, role, extra) =>
        agent(`seam-${i + 1}-${name}`, {
          project: repos[repo].path,
          workspace: inRepo(repo),
          model: repos[repo].coder ?? input.seam ?? SEAM,
          title: `${headline} · seam ${i + 1} ${repo}`,
          timeout: SESSION_TIMEOUT,
          quiet: QUIET,
          returns: Side,
          brief: fill(prompts.seam, {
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
          }),
        });
      const first = yield* side("provider", seam.provider, "serves", {
        served: "(nothing yet: you go first)",
        gaps: "(none: this is the first pass)",
      });
      const served = (s) => `${s.summary}\n\nIts files, in the worktree of \`${seam.provider}\`:\n${s.files.map((f) => `- \`${f}\``).join("\n")}`;
      const used = yield* Effect.all(
        seam.consumers.map((repo) =>
          side(`consumer-${repo}`, repo, "uses", { served: served(first.value), gaps: "(none: you report them)" }),
        ),
        { concurrency: "unbounded" },
      );
      const gaps = used.flatMap((u, n) => u.value.gaps.map((gap) => `\`${seam.consumers[n]}\`: ${gap}`));
      const final =
        gaps.length === 0
          ? first.value
          : (yield* side("provider-again", seam.provider, "serves", { served: served(first.value), gaps: gaps.map((g) => `- ${g}`).join("\n") })).value;
      // One review of the seam as built, on both sides; a side it finds wanting fixes it, the serving side first.
      let built = final;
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
                  `### \`${seam.consumers[n]}\` uses it, in \`${places[seam.consumers[n]].path}\`\n${u.value.summary}\n\n` +
                  `Its files:\n${u.value.files.map((f) => `- \`${f}\``).join("\n")}`,
              ),
            ].join("\n\n"),
            gaps: gaps.map((g) => `- ${g}`).join("\n") || "(none)",
            rules: rulesFor(...sides),
            quiet: QUIET,
          }),
        });
        const fixes = checked.outcome === "done" ? checked.value.fixes.filter((f) => sides.includes(f.repo)) : [];
        const fixesOf = (repo) => bullets(fixes.filter((f) => f.repo === repo).map((f) => f.fix));
        if (fixes.some((f) => f.repo === seam.provider))
          built = (yield* side("provider-review", seam.provider, "serves", {
            served: served(final),
            gaps: "(none: the review below is what is left)",
            review: fixesOf(seam.provider),
          })).value;
        yield* Effect.all(
          seam.consumers
            .filter((repo) => fixes.some((f) => f.repo === repo))
            .map((repo) =>
              side(`consumer-review-${repo}`, repo, "uses", {
                served: served(built),
                gaps: "(none: you report them)",
                review: fixesOf(repo),
              }),
            ),
          { concurrency: "unbounded" },
        );
        log.push(
          `# The review of the seam ${i + 1}\n\n${checked.outcome === "done" ? `${checked.value.note}\n\n${bullets(fixes.map((f) => `\`${f.repo}\`: ${f.fix}`))}` : `(no review: ${checked.reason})`}`,
        );
      }
      seams.push({ ...seam, summary: built.summary, files: built.files, gaps });
    }
    return seams;
  });
