// The end of an epic run: the summary, the branches pushed and a pull request per repository on GitHub, the result
// for the run that waits for it, the worktrees it no longer needs, and the thread told.
import { oneShot } from "./persist.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { live } from "./live.mjs";
import { Ci, budgetsOf, ciOf, ciOfProject } from "./review-loop-ci.mjs";
import { SUMMARIZER, SUMMARY_TIMEOUT, existingWorktree } from "./sessions.mjs";
import { comment, delivery, marker, mergeOrder, pullRequest, push, setPulls, sign } from "./github.mjs";
import { bullets, fill, git, loopPassed, notify, numbered, publicStep, resultOf } from "./shell.mjs";
import { rootAt } from "./epic-rules.mjs";
import { removeWorktree } from "./epic-repos.mjs";
import { EpicResult, Summary } from "./epic-schema.mjs";
import { needs } from "./epic-text.mjs";
import { step, toText } from "./step.mjs";

const S = Schema;

// Only CI can certify a new pairing. A fixer would invalidate the member's review.
const recheck = (member, root, branch, id) => live(`final-ci-${member.repo}`, { returns: Ci }, (prints) =>
  Effect.gen(function* () {
    const { repo, worktree, head } = member;
    yield* rootAt(worktree, branch, head);
    const { ci } = yield* ciOfProject(worktree);
    return yield* ciOf("final", {
      ci, prints, setup: { worktree, branch }, budgets: yield* budgetsOf(worktree),
      logs: join(tmpdir(), `epic-ci-${id}`, repo), epic: { repo, rulesRoot: root.worktree, rootHead: root.head },
    });
  }));

// `ctx` holds the run's values as they are when it ends.
export const finishOf = (ctx, disposition, outcome) =>
  Effect.gen(function* () {
    const { input, run, id, branch, task, headline, issue, prompts, log, places, last, tickets, config, plan } = ctx;
    const tasked = new Set(plan?.repos.map((r) => r.repo));
    const repos = [];
    for (const [repo, place] of Object.entries(places)) {
      const result = last[repo]?.result;
      const reviewed = tasked.has(repo) && loopPassed(result);
      let head;
      if (plan && !tasked.has(repo)) head = repo === "root" ? ctx.snapshot.head : place.base;
      else if (reviewed) head = result.head;
      else if (disposition !== "passed")
        head = yield* step(`end-tree-${repo}`, { returns: S.String }, git(place.path, "rev-parse", "HEAD"));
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
      for (const r of repos) yield* rootAt(r.worktree, branch, r.head);
    });
    if (disposition === "passed") {
      yield* step("accepted-trees", { returns: S.Void }, verify());
      const root = repos.find((r) => r.repo === "root");
      const failures = [];
      for (const member of repos) {
        if (member === root || !tasked.has(member.repo) || member.rootHead === root.head) continue;
        const check = yield* recheck(member, root, branch, id);
        if (check.code || check.timedOut || !check.stable || check.head !== member.head)
          failures.push(publicStep(run.id, `final-ci-${member.repo}`,
            `${member.repo} at ${member.head} failed CI with root ${root.head} (exit ${check.code})`));
        else member.rootHead = root.head;
      }
      if (failures.length) {
        disposition = "failed";
        outcome = failures.join("; ");
      }
    }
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
          outcome,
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
      if (required && landing.length) yield* step("publish-trees", { returns: S.Void }, verify());
      // A member push can start hosted CI. Publish even an unchanged local root base it needs.
      const publish = landing.toSorted((a, b) => Number(b.repo === "root") - Number(a.repo === "root"));
      for (const repo of publish) {
        const name = repo.repo;
        const part = plan.repos.find((r) => r.repo === name);
        const pushed = yield* delivery(required, `gh-push-${name}`, S.Boolean, Effect.gen(function* () {
          const changed = yield* push(repo.worktree, branch, places[name].base, repo.head);
          if (!changed && name === "root" && landing.some((r) => r.head !== places[r.repo].base))
            yield* git(repo.worktree, "push", "--no-follow-tags", "origin", `${repo.head}:refs/heads/${branch}`);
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
                    `\n\nPart of ${issue}, built by the epic \`${id}\`: ${outcome}.`,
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
          !plan ? `The epic \`${id}\` stopped: ${outcome}` :
          `## The epic \`${id}\` ${disposition}: ${outcome}\n\n${disposition === "passed" ? "✅" : "⚠️"} ${summary ?? ""}\n\n` +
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
    // shortcut: T3 tells no thread that a run it started has ended, so the run writes to it itself; drop this
    // step once T3 does.
    yield* notify(
      "notify",
      input.thread,
      `The epic run ${run.id} (${headline}) has ended: ${outcome}. Its work is on the branch ${branch} of each repository:\n` +
        bullets(repos.map((r) => `${r.repo}: ${[!gone.has(r.repo) && r.worktree, pulls.get(r.repo)].filter(Boolean).join(", ") || "no commits"}`)) +
        `\n\n${summary ?? ""}`,
    );
    return { outcome, disposition, summary, branch, repos: toText(repos) }; // T3 shows the first in the row of the run
  });
