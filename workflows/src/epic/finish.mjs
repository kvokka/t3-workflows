// The end of an epic run: the summary, the branches pushed and a pull request per repository on GitHub, the result
// for the run that waits for it, the worktrees it no longer needs, and the final notice.
import { oneShot } from "../sessions/persist.mjs";
import { outdated, recheck } from "../ci/final.mjs";
import { SUMMARIZER, SUMMARY_TIMEOUT, existingWorktree } from "../settings/roles.mjs";
import { comment, delivery, hasCommits, marker, mergeOrder, pullRequest, pushCommit, rootFirst, setPulls, sign } from "../github/github.mjs";
import { loopPassed } from "../runs/results.mjs";
import { bullets, fill, numbered } from "../sessions/prompts.mjs";
import { resultOf } from "../runs/runs.mjs";
import { notify, publicStep } from "../engine/shell.mjs";
import { onBranch } from "../runs/ownership.mjs";
import { removeWorktree } from "../runs/worktrees.mjs";
import { EpicResult, Summary } from "./schema.mjs";
import { needs } from "./text.mjs";
import { step, toText } from "../engine/step.mjs";
import { pairText } from "../evidence/comparison.mjs";
import { publishComparisons } from "../program/evidence.mjs";

const S = Schema;

// `ctx` holds the run's values as they are when it ends: without the repositories or the plan when it ends before them.
export const finishOf = (ctx, disposition, outcome) =>
  Effect.gen(function* () {
    const { input, run, id, branch, task, headline, issue, prompts, log, places, last, tickets, plan } = ctx;
    const tasked = new Set(plan?.repos.map((r) => r.repo));
    const repos = [];
    const checkout = (repo, head) => onBranch({
      project: repo === "root" ? input.root : ctx.repos[repo].path,
      worktree: places[repo].path, branch, base: places[repo].base, clean: disposition === "passed",
    }, head);
    for (const [repo, place] of Object.entries(places)) {
      const result = last[repo]?.result;
      const reviewed = tasked.has(repo) && loopPassed(result);
      let head;
      if (plan && !tasked.has(repo)) head = repo === "root" ? ctx.snapshot.head : place.base;
      else if (reviewed) head = result.head;
      else if (disposition !== "passed")
        head = yield* step(`end-tree-${repo}`, { returns: S.String },
          Effect.map(checkout(repo, result?.head), (at) => at.head));
      if (!head) return yield* Effect.fail(new Error(`No accepted commit for ${repo}`));
      repos.push({
        repo,
        path: repo === "root" ? input.root : ctx.repos[repo].path,
        worktree: place.path,
        head,
        ...(reviewed && result.rootHead && { rootHead: result.rootHead }),
        ...(reviewed && result.comparison && { comparison: result.comparison }),
        issue: tickets[repo] ?? null,
        pull: null,
      });
    }
    const verify = () => Effect.gen(function* () {
      for (const r of repos) yield* checkout(r.repo, r.head);
    });
    if (disposition === "passed") {
      yield* step("accepted-trees", { returns: S.Void }, verify());
      const root = repos.find((r) => r.repo === "root");
      // The root commit each member's gate last saw: its loop's with a task, the root's base without one.
      const since = Object.fromEntries(Object.keys(ctx.repos).filter((name) => name !== "root")
        .map((name) => [name, repos.find((r) => r.repo === name)?.rootHead ?? places.root.base]));
      const affected = yield* outdated("shared-checks", root, since);
      // A large epic may have scouted only a subset of the map.
      const added = affected.filter((repo) => !places[repo]);
      if (added.length) yield* ctx.worktrees(added);
      for (const repo of added)
        repos.push({ repo, path: ctx.repos[repo].path, worktree: places[repo].path, head: places[repo].base, issue: null, pull: null });
      const pending = repos.filter((r) => r === root ? !tasked.has("root") && root.head !== places.root.base : affected.includes(r.repo));
      const failures = yield* recheck({ run, branch, root, pending, approved: [ctx.snapshot] });
      if (failures.length) {
        disposition = "failed";
        outcome = failures.join("; ");
      }
    }
    const notice = disposition === "stopped" ? publicStep(run.id, "result", "Epic stopped") : outcome;
    let summary = null;
    let brief = null;
    const rest = plan?.rest?.trim() || null;
    // A summary needs a history to tell: seams or loops in the log after the plan. Without one the outcome says it all.
    if (plan && log.length > 1) {
      const summed = yield* oneShot(run.id, "summary", {
        project: input.root,
        workspace: existingWorktree(places.root.path, branch),
        model: input.summarizer ?? SUMMARIZER,
        title: `${headline} · summary`,
        timeout: SUMMARY_TIMEOUT,
        returns: Summary,
        brief: fill(prompts.summary, {
          outcome: notice,
          task,
          branch,
          places: bullets(repos.map((r) => `\`${r.repo}\`: \`${r.worktree}\`, at ${r.head}`)),
          log: [...log, ...Object.entries(last).map(([name, loop]) =>
            `## Latest loop of ${name}\n${loop.result?.outcome ?? loop.outcome}\n${loop.result?.summary ?? ""}`)].join("\n\n") || "(nothing)",
        }),
      });
      if (summed.outcome === "done") brief = { done: summed.value.done, owner: summed.value.owner };
      summary = brief ? `${brief.done}\n\n${needs(brief.owner)}${summed.value.details}` : `(no summary: ${summed.notice})`;
    }
    // A passed epic waits for each changed repository. A failed build still reports its available drafts.
    let publication = "";
    let ready = false;
    if (issue && plan && input.push !== false) {
      const required = disposition === "passed";
      yield* step("publish-trees", { returns: S.Void }, verify());
      // A member push can start hosted CI. Publish even an unchanged local root base it needs.
      const publish = rootFirst(repos.filter((r) => r.repo === "root" || tasked.has(r.repo)));
      const { published: pairs, refused: unavailable } = required
        ? yield* publishComparisons(run.id, branch, publish) : { published: Object.create(null), refused: [] };
      for (const repo of publish) {
        const name = repo.repo;
        const part = plan.repos.find((r) => r.repo === name);
        const pushed = yield* delivery(required, `gh-push-${name}`, S.Boolean, Effect.gen(function* () {
          yield* checkout(name, repo.head);
          const changed = yield* hasCommits(repo.worktree, repo.head, places[name].base);
          if (changed || (name === "root" && publish.some((r) => r.head !== places[r.repo].base)))
            yield* pushCommit(repo.worktree, branch, repo.head, name === "root" ? null : publish[0]);
          return changed;
        }));
        if (pushed.outcome === "done" && !pushed.value) continue;
        const opened =
          pushed.outcome === "failed"
            ? pushed
            : yield* delivery(
                required, `gh-pull-${name}`, S.String,
                pullRequest(repo.worktree, branch, repo.head, {
                  title: plan.title,
                  draft: !required,
                  body: (url) =>
                    (pairs[name] ? pairText(pairs[name], url) + "\n\n" : "") +
                    // When the root alone has a task, the epic's issue is its ticket.
                    (part
                      ? `${part.task}\n\nDone when: ${part.done}\n\nCloses ${tickets[name] ?? issue}`
                      : `What the repositories share, as the epic changed it: ${plan.root}`) +
                    `\n\nPart of ${issue}, built by the epic \`${id}\`: ${notice}.`,
                }),
              );
        if (opened.outcome === "done") repo.pull = opened.value;
        else {
          const failedStep = pushed.outcome === "failed" ? `gh-push-${name}` : `gh-pull-${name}`;
          unavailable.push(`\`${name}\`: ${publicStep(run.id, failedStep, "Pull request unavailable")}`);
        }
        if (name === "root" && pushed.outcome === "failed") {
          for (const member of publish.slice(1)) if (member.head !== places[member.repo].base)
            unavailable.push(`\`${member.repo}\`: Skipped because the root commit was not published.`);
          break;
        }
      }
      const opened = new Map(publish.filter((r) => r.pull).map((r) => [r.repo, r]));
      const names = tasked.has("root") ? [...tasked] : ["root", ...tasked];
      const pulls = mergeOrder(names.filter((name) => opened.has(name)), plan.seams).map((name) => opened.get(name));
      if (required && pulls.length) {
        const batch = pulls.map((r) => ({ path: r.worktree, head: r.head, url: r.pull }));
        yield* step("gh-ready", { returns: S.Void }, setPulls(run.id, branch, batch));
        ready = true;
      }
      publication = [
        pulls.length && `🔀 **Pull requests${required ? "" : " (drafts)"}, in the order to merge**\n\n` +
          numbered(pulls.map(({ repo, pull }) => `\`${repo}\`: ${pull}`)),
        ...pulls.filter((r) => pairs[r.repo]).map((r) => pairText(pairs[r.repo], r.pull.split("/pull/")[0])),
        unavailable.length && `⚠️ **Publication failures**\n\n${bullets(unavailable)}`,
      ].filter(Boolean).join("\n\n") || "No pull requests. No repository has new commits.";
    }
    if (issue) {
      yield* delivery(
        !input.waited, "gh-end", S.String,
        comment(
          input.root,
          issue,
          marker("epic", run.id, "end", disposition),
          !plan ? `The epic \`${id}\` stopped: ${notice}` :
          `## The epic \`${id}\` ${disposition}: ${notice}\n\n` +
            (summary ? `${disposition === "passed" ? "✅" : "⚠️"} ${summary}\n\n` : "") +
            (rest ? `🧩 **Not built here, for a later epic**\n\n${rest}\n\n` : "") +
            (input.push === false
              ? `The work is on the branch \`${branch}\` of each repository, not pushed.`
              : publication),
        ),
      );
      // The owner's turn: the pull requests wait for their review. Under a program the issue is a milestone's,
      // and the program says where it stands.
      if (ready)
        yield* step.try("gh-review", { returns: S.String }, sign(input.root, issue, { status: "In review" }));
    }
    if (publication) summary = [summary, publication].filter(Boolean).join("\n\n");
    yield* step(
      "result",
      { returns: S.Void },
      Effect.andThen(disposition === "passed" ? verify() : Effect.void,
        Effect.asVoid(resultOf(run.id, EpicResult).set({ disposition, outcome, branch, repos, summary, brief, rest, issue }))),
    );
    // The worktrees the run made itself go once the work passed and is whole on GitHub: a build folder in each is
    // what fills a disk. git refuses one with changes it does not hold, and that one stays.
    const landed = ready && repos.every((r) => r.pull || r.head === places[r.repo].base);
    const gone = new Set(); // the repositories whose worktree is removed
    if (landed) {
      for (const r of repos) {
        if (!places[r.repo].created) continue;
        const removed = yield* step.try(`worktree-${r.repo}/remove`, { returns: S.String }, removeWorktree(r, branch, run.id));
        if (removed.outcome === "done") gone.add(r.repo);
      }
    }
    yield* notify(
      "notify",
      input.thread,
      run.id,
      `The epic run ${run.id} (${headline}) has ended: ${outcome}. Its work is on the branch ${branch} of each repository:\n` +
        bullets(repos.map((r) => `${r.repo}: ${gone.has(r.repo) ? "worktree removed" : r.worktree}`)) +
        `\n\n${summary ?? ""}` +
        repos.filter((r) => !r.pull && r.comparison).map((r) => `\n\n${pairText(r.comparison)}`).join(""),
    );
    return { outcome, disposition, summary, branch, repos: toText(repos) }; // T3 shows the first in the row of the run
  });
