// The end of an epic run: the summary, the branches pushed and a pull request per repository on GitHub, the result
// for the run that waits for it, the worktrees it no longer needs, and the thread told.
import { comment, marker, mergeOrder, pullRequest, push, sign } from "./github.mjs";
import { exec, fill, git, resultOf } from "./shell.mjs";
import { EpicResult, SUMMARIZER, Summary } from "./epic-schema.mjs";
import { needs, numbered } from "./epic-text.mjs";

const { step, agent } = T3;
const S = Schema;

// `ctx` holds the run's values as they are when it ends.
export const finishOf = (ctx, disposition, outcome) =>
  Effect.gen(function* () {
    const { input, run, id, branch, task, headline, issue, prompts, log, places, tickets, config, plan, verdict, cause, stand } = ctx;
    const repos = [];
    for (const [repo, place] of Object.entries(places))
      repos.push({
        repo,
        path: repo === "root" ? input.root : config.value.repos[repo].path,
        worktree: place.path,
        head: (yield* step(`end-tree-${repo}`, { returns: S.String }, git(place.path, "rev-parse", "HEAD"))),
        issue: tickets[repo] ?? null,
        pull: null,
      });
    let summary = null;
    let brief = null;
    const rest = plan?.rest?.trim() || null;
    if (places.root) {
      const summed = yield* agent.try("summary", {
        project: input.root,
        workspace: { type: "existing_worktree", worktreePath: places.root.path, branch },
        model: input.summarizer ?? SUMMARIZER,
        title: `${headline} · summary`,
        timeout: "20 minutes",
        returns: Summary,
        brief: fill(prompts.summary, {
          outcome,
          task,
          branch,
          places: repos.map((r) => `- \`${r.repo}\`: \`${r.worktree}\`, at ${r.head}`).join("\n"),
          landing:
            issue && plan && input.push !== false
              ? "Right after your summary the workflow pushes these branches and opens a pull request for each, and " +
                "lists them under it: say nothing of pushing or of pull requests."
              : "The branches are local: nothing is pushed.",
          log: log.join("\n\n") || "(nothing)",
        }),
      });
      if (summed.outcome === "done") brief = { done: summed.value.done, owner: summed.value.owner };
      summary = brief ? `${brief.done}\n\n${needs(brief.owner)}${summed.value.details}` : `(no summary: ${summed.reason})`;
    }
    // GitHub, once the plan is on the issue. A failure here is told in the comment and never holds the result back.
    if (issue && plan) {
      const pulls = [];
      const landing =
        input.push === false
          ? []
          : [...new Set(["root", ...mergeOrder(plan.repos.map((r) => r.repo), plan.seams)])].flatMap((name) => repos.filter((r) => r.repo === name));
      for (const repo of landing) {
        const name = repo.repo;
        const part = plan.repos.find((r) => r.repo === name);
        const pushed = yield* step.try(`gh-push-${name}`, { returns: S.Boolean }, push(repo.worktree, branch, places[name].base));
        if (pushed.outcome === "done" && !pushed.value) continue;
        const opened =
          pushed.outcome === "failed"
            ? pushed
            : yield* step.try(
                `gh-pull-${name}`,
                { returns: S.String },
                pullRequest(repo.worktree, branch, {
                  title: plan.title,
                  draft: disposition !== "passed",
                  body:
                    // When the root alone has a task, the epic's issue is its ticket.
                    (part
                      ? `${part.task}\n\nDone when: ${part.done}\n\nCloses ${tickets[name] ?? issue}`
                      : `What the repositories share, as the epic changed it: ${plan.root}`) +
                    `\n\nPart of ${issue}, built by the epic \`${id}\`: ${outcome}.`,
                }),
              );
        if (opened.outcome === "done") repo.pull = opened.value;
        pulls.push(`\`${name}\`: ${opened.outcome === "done" ? opened.value : `no pull request: ${opened.reason}`}`);
      }
      yield* step.try(
        "gh-end",
        { returns: S.String },
        comment(
          input.root,
          issue,
          marker("epic", run.id, "end"),
          `## The epic \`${id}\` ${disposition}: ${outcome}\n\n${disposition === "passed" ? "✅" : "⚠️"} ${summary ?? ""}\n\n` +
            (rest ? `🧩 **Not built here, for a later epic**\n\n${rest}\n\n` : "") +
            (input.push === false
              ? `The work is on the branch \`${branch}\` of each repository, not pushed.`
              : `🔀 **Pull requests${disposition === "passed" ? "" : " (drafts)"}, in the order to merge**\n\n` +
                (numbered(pulls) || "(none: no repository has commits)")) +
            (verdict ? `\n\n<details><summary>What QA found</summary>\n\n${verdict}\n\n</details>` : "") +
            (cause ? `\n\n<details><summary>What the architect found behind it</summary>\n\n${cause}\n\n</details>` : ""),
        ),
      );
      // The owner's turn: the pull requests wait for their review. Under a program the issue is a milestone's,
      // and the program says where it stands.
      if (input.push !== false && disposition === "passed" && repos.some((r) => r.pull))
        yield* step.try("gh-review", { returns: S.String }, sign(input.root, issue, { status: "In review" }));
    }
    yield* step(
      "result",
      { returns: S.Void },
      Effect.asVoid(resultOf(run.id, EpicResult).set({ disposition, outcome, branch, repos, summary, brief, rest, issue, stand })),
    );
    // The worktrees the run made itself go once the work passed and is whole on GitHub: a build folder in each is
    // what fills a disk. git refuses one with changes it does not hold, and that one stays.
    const landed = disposition === "passed" && repos.some((r) => r.pull) && repos.every((r) => r.pull || r.head === places[r.repo].base);
    const gone = new Set(); // the repositories whose worktree is removed
    if (landed && !input.worktrees)
      for (const r of repos)
        if ((yield* step.try(`worktree-${r.repo}/remove`, { returns: S.String }, git(r.path, "worktree", "remove", r.worktree))).outcome === "done")
          gone.add(r.repo);
    // shortcut: T3 tells no thread that a run it started has ended, so the run writes to it itself; drop this
    // step once T3 does.
    if (input.thread)
      yield* step(
        "notify",
        { returns: S.Number },
        Effect.map(
          exec("t3", [
            "thread",
            "send",
            input.thread,
            `The epic run ${run.id} (${headline}) has ended: ${outcome}. Its work is on the branch ${branch} of ` +
              `each repository:\n${repos.map((r) => `- ${r.repo}: ${[!gone.has(r.repo) && r.worktree, r.pull && `pull request ${r.pull}`].filter(Boolean).join(", ") || "no commits"}`).join("\n")}\n\n${summary ?? ""}\n\n` +
              `Give the owner this summary, in the language you speak with them; do nothing else.`,
          ]),
          (r) => r.code,
        ),
      );
    return { disposition, outcome, branch, repos, summary };
  });
