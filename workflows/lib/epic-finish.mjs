// The end of an epic run: the summary, the branches pushed and a pull request per repository on GitHub, the result
// for the run that waits for it, the worktrees it no longer needs, and the final notice.
import { oneShot } from "./persist.mjs";
import { consumers, recheck } from "./final-ci.mjs";
import { SUMMARIZER, SUMMARY_TIMEOUT, existingWorktree } from "./sessions.mjs";
import { comment, delivery, hasCommits, marker, mergeOrder, pullRequest, pushCommit, rootFirst, setPulls, sign } from "./github.mjs";
import { bullets, fill, loopPassed, notify, numbered, publicStep, resultOf } from "./shell.mjs";
import { ruleFailures } from "./epic-rules.mjs";
import { onBranch } from "./ownership.mjs";
import { removeWorktree } from "./epic-repos.mjs";
import { EpicResult, Summary } from "./epic-schema.mjs";
import { needs } from "./epic-text.mjs";
import { step, toText } from "./step.mjs";

const S = Schema;

// `ctx` holds the run's values as they are when it ends.
export const finishOf = (ctx, disposition, outcome) =>
  Effect.gen(function* () {
    const { input, run, id, branch, task, headline, issue, prompts, log, places, last, tickets, config, plan } = ctx;
    const tasked = new Set(plan?.repos.map((r) => r.repo));
    const repos = [];
    const checkout = (repo, head) => onBranch({
      project: repo === "root" ? input.root : config.value.repos[repo].path,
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
        path: repo === "root" ? input.root : config.value.repos[repo].path,
        worktree: place.path,
        head,
        ...(reviewed && result.rootHead && { rootHead: result.rootHead }),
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
      const untouched = Object.keys(config.value.repos).filter((name) => name !== "root" && !tasked.has(name));
      const affected = yield* consumers("shared-checks", root, places.root.base, untouched);
      // A large epic may have scouted only a subset of the map.
      for (const repo of affected) if (!places[repo]) {
        const place = places[repo] = yield* ctx.worktree(repo);
        repos.push({ repo, path: config.value.repos[repo].path, worktree: place.path, head: place.base, issue: null, pull: null });
      }
      const pending = repos.filter((r) => r === root
        ? !tasked.has("root") && root.head !== places.root.base
        : (tasked.has(r.repo) || affected.includes(r.repo)) && r.rootHead !== root.head);
      const failures = yield* recheck(run, "final-ci", branch, root, pending);
      if (root.head !== ctx.snapshot.head)
        failures.push(...(yield* ruleFailures(run, "final-rules", root, branch, [ctx.snapshot])));
      if (failures.length) {
        disposition = "failed";
        outcome = failures.join("; ");
      }
    }
    const notice = disposition === "stopped" ? publicStep(run.id, "result", "Epic stopped") : outcome;
    let summary = null;
    let brief = null;
    const rest = plan?.rest?.trim() || null;
    if (places.root) {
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
          landing:
            issue && plan && input.push !== false
              ? "Right after your summary the workflow pushes these branches and opens a pull request for each, and " +
                "lists them under it: say nothing of pushing or of pull requests."
              : "The branches are local: nothing is pushed.",
          log: [...log, ...Object.entries(last).map(([name, loop]) =>
            `## Latest loop of ${name}\n${loop.result?.outcome ?? loop.outcome}\n${loop.result?.summary ?? ""}`)].join("\n\n") || "(nothing)",
        }),
      });
      if (summed.outcome === "done") brief = { done: summed.value.done, owner: summed.value.owner };
      summary = brief ? `${brief.done}\n\n${needs(brief.owner)}${summed.value.details}` : `(no summary: ${summed.notice})`;
    }
    // A passed epic waits for each changed repository. A failed build still reports its available drafts.
    const pulls = new Map();
    let landing = [];
    if (issue && plan) {
      const required = disposition === "passed";
      landing =
        input.push === false
          ? []
          : mergeOrder(plan.repos.map((r) => r.repo), plan.seams).flatMap((name) => repos.filter((r) => r.repo === name));
      if (landing.length) yield* step("publish-trees", { returns: S.Void }, verify());
      // A member push can start hosted CI. Publish even an unchanged local root base it needs.
      const publish = rootFirst(landing);
      for (const repo of publish) {
        const name = repo.repo;
        const part = plan.repos.find((r) => r.repo === name);
        const pushed = yield* delivery(required, `gh-push-${name}`, S.Boolean, Effect.gen(function* () {
          yield* checkout(name, repo.head);
          const changed = yield* hasCommits(repo.worktree, repo.head, places[name].base);
          if (changed || (name === "root" && landing.some((r) => r.head !== places[r.repo].base)))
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
                  body: () =>
                    // When the root alone has a task, the epic's issue is its ticket.
                    (part
                      ? `${part.task}\n\nDone when: ${part.done}\n\nCloses ${tickets[name] ?? issue}`
                      : `What the repositories share, as the epic changed it: ${plan.root}`) +
                    `\n\nPart of ${issue}, built by the epic \`${id}\`: ${notice}.`,
                }),
              );
        if (opened.outcome === "done") repo.pull = opened.value;
        const failedStep = pushed.outcome === "failed" ? `gh-push-${name}` : `gh-pull-${name}`;
        pulls.set(name, opened.outcome === "done" ? opened.value : publicStep(run.id, failedStep, "Pull request unavailable"));
        if (name === "root" && pushed.outcome === "failed") {
          for (const member of publish.slice(1)) if (member.head !== places[member.repo].base)
            pulls.set(member.repo, "Skipped because the root commit was not published.");
          break;
        }
      }
      if (required && pulls.size) {
        const ready = landing.filter((r) => r.pull).map((r) => ({ path: r.worktree, head: r.head, url: r.pull }));
        yield* step("gh-ready", { returns: S.Void }, setPulls(run.id, branch, ready));
      }
    }
    if (issue) {
      yield* delivery(
        !input.waited, "gh-end", S.String,
        comment(
          input.root,
          issue,
          marker("epic", run.id, "end", disposition),
          !plan ? `The epic \`${id}\` stopped: ${notice}` :
          `## The epic \`${id}\` ${disposition}: ${notice}\n\n${disposition === "passed" ? "✅" : "⚠️"} ${summary ?? ""}\n\n` +
            (rest ? `🧩 **Not built here, for a later epic**\n\n${rest}\n\n` : "") +
            (input.push === false
              ? `The work is on the branch \`${branch}\` of each repository, not pushed.`
              : `🔀 **Pull requests${disposition === "passed" ? "" : " (drafts)"}, in the order to merge**\n\n` +
                (numbered(landing.filter((r) => pulls.has(r.repo)).map(({ repo }) => `\`${repo}\`: ${pulls.get(repo)}`)) || "(none: no repository has commits)")),
        ),
      );
      // The owner's turn: the pull requests wait for their review. Under a program the issue is a milestone's,
      // and the program says where it stands.
      if (disposition === "passed" && pulls.size)
        yield* step.try("gh-review", { returns: S.String }, sign(input.root, issue, { status: "In review" }));
    }
    yield* step(
      "result",
      { returns: S.Void },
      Effect.andThen(disposition === "passed" ? verify() : Effect.void,
        Effect.asVoid(resultOf(run.id, EpicResult).set({ disposition, outcome, branch, repos, summary, brief, rest, issue }))),
    );
    // The worktrees the run made itself go once the work passed and is whole on GitHub: a build folder in each is
    // what fills a disk. git refuses one with changes it does not hold, and that one stays.
    const landed = disposition === "passed" && repos.some((r) => r.pull) && repos.every((r) => r.pull || r.head === places[r.repo].base);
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
        bullets(repos.map((r) => `${r.repo}: ${[!gone.has(r.repo) && r.worktree, pulls.get(r.repo)].filter(Boolean).join(", ") || "no commits"}`)) +
        `\n\n${summary ?? ""}`,
    );
    return { outcome, disposition, summary, branch, repos: toText(repos) }; // T3 shows the first in the row of the run
  });
