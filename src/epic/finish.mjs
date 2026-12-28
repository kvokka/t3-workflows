// The end of an epic run: the summary, the branches pushed and a pull request per repository on GitHub. Then the result
// for the run that waits for it, the worktrees it no longer needs, and the final notice.
import { recheck } from "../ci/final.mjs";
import { wanted } from "../engine/executions.mjs";
import { publicStep } from "../engine/links.mjs";
import { notify } from "../engine/notices.mjs";
import { READ_RETRY, step, toText, tryPromise } from "../engine/step.mjs";
import { bullets, fill, numbered } from "../engine/text.mjs";
import { pairText } from "../evidence/comparison.mjs";
import { publishComparisons } from "../evidence/publish.mjs";
import { comment } from "../github/comments.mjs";
import { marker } from "../github/gh.mjs";
import { sign } from "../github/issues.mjs";
import { delivery, hasCommits, isOver, mergeOrder, platformFirst, pullRequest, pullStates, pushCommit, setPulls, stillReady } from "../github/pulls.mjs";
import { Tree } from "../git/tree.mjs";
import { lawsChanged, PLATFORM } from "../project/platform.mjs";
import { lastWord, takenOver } from "../runs/checkouts.mjs";
import { onBranch } from "../runs/ownership.mjs";
import { loopPassed } from "../runs/results.mjs";
import { resultOf } from "../runs/runs.mjs";
import { removeWorktree } from "../runs/worktrees.mjs";
import { existingWorktree, SUMMARY_TIMEOUT } from "../sessions/limits.mjs";
import { oneShot } from "../sessions/persist.mjs";
import { sessionOf } from "../settings/run.mjs";
import { CHANGED_LAWS } from "./loops.mjs";
import { EpicResult, Summary, treeOf } from "./schema.mjs";
import { needs } from "./text.mjs";

const { stop } = T3;
const S = Schema;

// How an epic ends once somebody has closed its issue: for the person in T3, and there.
export const closedOutcome = (issue) => `somebody closed ${issue}, which ends the epic. Open it again, then use /t3 resume to go on`;
const closedNotice = (issue, root) => `somebody closed ${root === issue ? "this issue" : root}. Open it again, then use \`/t3 resume\` to go on`;

// `ctx` holds the run's values as they are when it ends: without the repositories or the plan when it ends before them.
// What this machine lacks (`lacking`) can be what a comment takes, so such an end goes on without one.
export const finishOf = (ctx, disposition, outcome) =>
  Effect.gen(function* () {
    const { input, run, settings, refs, id, branch, task, headline, issue, lacking, prompts, log, places, last, tickets, plan } = ctx;
    const passes = disposition !== "stopped"; // its caller hasn't ended the run by itself
    // Somebody can close the issue at any time, also during the question whose answer ends the run and during the summary.
    const closing = (name) => Effect.gen(function* () {
      if (ctx.withheld || !(ctx.withheld = yield* ctx.closed(name))) return;
      if (passes) [disposition, outcome, notice] = ["stopped", closedOutcome(ctx.root), closedNotice(issue, ctx.root)];
    });
    let notice;
    yield* closing("open-end");
    const tasked = new Set(plan?.repos.map((r) => r.repo));
    const repos = [];
    const known = {}; // how the run left the worktrees of what did not pass, by the look at the end
    const checkout = (repo, head) => onBranch({ ...treeOf(ctx, repo), base: places[repo].base, clean: disposition === "passed" }, head);
    for (const [repo, place] of Object.entries(places)) {
      const result = last[repo]?.result;
      const reviewed = tasked.has(repo) && loopPassed(result);
      let head;
      if (plan && !tasked.has(repo)) head = repo === PLATFORM ? ctx.planned : place.base;
      else if (reviewed) head = result.head;
      else if (disposition !== "passed")
        ({ head } = known[repo] = yield* step(`end-tree-${repo}`, { returns: Tree }, Effect.gen(function* () {
          const at = yield* takenOver(run.id, treeOf(ctx, repo), yield* lastWord(place.path, branch));
          return yield* checkout(repo, at.head);
        })));
      if (!head) return yield* Effect.fail(new Error(`No accepted commit for ${repo}`));
      repos.push({
        repo,
        path: ctx.repos[repo].path,
        worktree: place.path,
        head,
        ...(reviewed && result.comparison && { comparison: result.comparison }),
        issue: tickets[repo] ?? null,
        pull: null,
      });
    }
    const verify = () => Effect.gen(function* () {
      for (const r of repos) yield* checkout(r.repo, r.head);
    });
    let checked;
    if (disposition === "passed") {
      yield* step("accepted-trees", { returns: S.Void }, verify());
      const platform = repos.find((r) => r.repo === PLATFORM);
      const { base } = places[PLATFORM];
      const changed = yield* step("final-laws", { returns: S.Boolean, retry: READ_RETRY },
        tryPromise(() => lawsChanged(platform.worktree, ctx.planned, platform.head)));
      // No loop checked what the architect alone committed.
      if (!changed && !tasked.has(PLATFORM) && platform.head !== base) checked = yield* recheck(run, branch, { ...platform, creator: places[PLATFORM].creator });
      const failure = changed ? CHANGED_LAWS : checked?.failed;
      if (failure) {
        disposition = "failed";
        outcome = failure;
      }
    }
    notice = ctx.withheld ? closedNotice(issue, ctx.root)
      : disposition === "stopped" ? publicStep(run.id, "result", "Epic stopped") : outcome;
    let summary = null;
    let brief = null;
    const rest = plan?.rest?.trim() || null;
    // A summary needs a history to tell: seams or loops in the log after the plan. Without one the outcome says it all.
    if (plan && log.length > 1 && !ctx.withheld) {
      const platform = repos.find((r) => r.repo === PLATFORM);
      const at = checked?.left ?? known[PLATFORM] ?? { branch, head: platform.head, dirty: 0 };
      const summed = yield* oneShot(run.id, "summary", {
        checkout: { ...treeOf(ctx, PLATFORM), at },
        project: input.project,
        workspace: existingWorktree(places[PLATFORM].path, branch),
        ...sessionOf(settings, "summarizer"), refs: refs[PLATFORM],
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
        leads: [ctx.wish],
      });
      if (summed.outcome === "done") brief = { done: summed.value.done, owner: summed.value.owner };
      summary = brief ? `${brief.done}\n\n${needs(brief.owner)}${summed.value.details}` : `(no summary: ${summed.notice})`;
      // What that session changed there is work that nobody accepted, as in a loop. No other person has to answer for it.
      const { left } = summed;
      if (disposition === "passed" && left && (left.dirty || left.head !== platform.head)) {
        disposition = "failed";
        outcome = notice = `not passed: the session of the summary changed \`${PLATFORM}\` (${platform.head} to ${left.head}, ${left.dirty} uncommitted paths)`;
      }
      if (left?.branch === branch) platform.head = left.head;
    }
    // A passed epic waits for each changed repository. A failed build still reports the pull requests it has.
    let publication = "";
    let ready = false;
    const batch = []; // the pull requests made ready
    yield* closing("open-publish");
    if (issue && plan && input.push !== false && !ctx.withheld) {
      const required = disposition === "passed";
      yield* step("publish-trees", { returns: S.Void }, verify());
      // A member push can start hosted CI. Publish even an unchanged local base of the platform it needs.
      const publish = platformFirst(repos.filter((r) => r.repo === PLATFORM || tasked.has(r.repo)));
      const { published: pairs, refused: unavailable } = required
        ? yield* publishComparisons(run.id, branch, publish) : { published: Object.create(null), refused: [] };
      for (const repo of publish) {
        const name = repo.repo;
        const part = plan.repos.find((r) => r.repo === name);
        const pushed = yield* delivery(required, `gh-push-${name}`, S.Boolean, Effect.gen(function* () {
          yield* checkout(name, repo.head);
          const changed = yield* hasCommits(repo.worktree, repo.head, places[name].base);
          if (changed || (name === PLATFORM && publish.some((r) => r.head !== places[r.repo].base)))
            yield* pushCommit(run.id, repo.worktree, branch, repo.head, { platform: name !== PLATFORM && publish[0] });
          return changed;
        }));
        if (pushed.outcome === "done" && !pushed.value) continue;
        const opened =
          pushed.outcome === "failed"
            ? pushed
            : yield* delivery(
                required, `gh-pull-${name}`, S.String,
                pullRequest(repo.worktree, branch, repo.head, {
                  before: wanted(run.id),
                  title: plan.title,
                  draft: !required,
                  body: (url) =>
                    (pairs[name] ? pairText(pairs[name], url) + "\n\n" : "") +
                    // When the platform alone has a task, the epic's issue is its ticket.
                    (part
                      ? `${part.task}\n\nDone when: ${part.done}\n\nCloses ${tickets[name] ?? issue}`
                      : `What the repositories share, as the epic changed it: ${plan.shared}`) +
                    `\n\nPart of ${issue}, built by the epic \`${id}\`: ${notice}.`,
                }),
              );
        if (opened.outcome === "done") repo.pull = opened.value;
        else {
          const failedStep = pushed.outcome === "failed" ? `gh-push-${name}` : `gh-pull-${name}`;
          unavailable.push(`\`${name}\`: ${publicStep(run.id, failedStep, "Pull request unavailable")}`);
        }
        if (name === PLATFORM && pushed.outcome === "failed") {
          for (const member of publish.slice(1)) if (member.head !== places[member.repo].base)
            unavailable.push(`\`${member.repo}\`: Skipped because the platform's commit was not published.`);
          break;
        }
      }
      const opened = new Map(publish.filter((r) => r.pull).map((r) => [r.repo, r]));
      const names = tasked.has(PLATFORM) ? [...tasked] : [PLATFORM, ...tasked];
      const pulls = mergeOrder(names.filter((name) => opened.has(name)), plan.seams).map((name) => opened.get(name));
      if (required && pulls.length) {
        batch.push(...pulls.map((r) => ({ path: r.worktree, head: r.head, url: r.pull })));
        yield* step("gh-ready", { returns: S.Void }, setPulls(run.id, branch, batch));
        ready = true;
      }
      const states = !required && pulls.length ? yield* pullStates("gh-states", pulls.map((r) => ({ path: r.worktree, url: r.pull }))) : {};
      const listed = ({ repo, pull }) => `\`${repo}\`: ${pull}${states[pull] ? ` (${states[pull]})` : ""}`;
      const over = pulls.filter((r) => isOver(states[r.pull])), open = pulls.filter((r) => !over.includes(r));
      publication = [
        open.length && `🔀 **Pull requests, in the order to merge**\n\n${numbered(open.map(listed))}`,
        over.length && `**No longer open**\n\n${bullets(over.map(listed))}`,
        ...pulls.filter((r) => pairs[r.repo]).map((r) => pairText(pairs[r.repo], r.pull.split("/pull/")[0])),
        unavailable.length && `⚠️ **Publication failures**\n\n${bullets(unavailable)}`,
      ].filter(Boolean).join("\n\n") || "No pull requests. No repository has new commits.";
    }
    if (issue) {
      const told = marker("epic", run.id, "end", disposition);
      // GitHub can have been away since the work was ready.
      const still = Effect.gen(function* () {
        if (input.parent || disposition !== "passed") return;
        yield* verify();
        yield* stillReady(branch, batch);
      });
      yield* delivery(
        !input.parent && !lacking, "gh-end", S.String,
        comment(
          run.id,
          input.project,
          issue,
          told,
          !plan ? `The epic \`${id}\` stopped: ${notice}` :
          `## The epic \`${id}\` ${disposition}: ${notice}\n\n` +
            (summary ? `${disposition === "passed" ? "✅" : "⚠️"} ${summary}\n\n` : "") +
            (rest ? `🧩 **Not built here, for a later epic**\n\n${rest}\n\n` : "") +
            (input.push === false
              ? `The work is on the branch \`${branch}\` of each repository, not pushed.`
              : publication),
          still,
        ),
      );
      // The owner's turn: the pull requests wait for their review. Under a program the issue is a milestone's,
      // and the program says where it stands.
      if (ready)
        yield* step.try("gh-review", { returns: S.String }, sign(input.project, issue, { status: "In review" }));
    }
    if (publication) summary = [summary, publication].filter(Boolean).join("\n\n");
    yield* step(
      "result",
      { returns: S.Void },
      Effect.andThen(disposition === "passed" ? verify() : Effect.void,
        Effect.asVoid(resultOf(run.id, EpicResult).set({ disposition, outcome, branch, repos, summary, brief, rest, issue }))),
    );
    // The worktrees the run made itself go once the work passed and is whole on GitHub: a build folder in each is
    // what fills a disk. One with changes, or with another repository that has work of its own, stays.
    const landed = ready && repos.every((r) => r.pull || r.head === places[r.repo].base);
    const gone = new Map(); // what became of the worktree of a repository
    if (landed) {
      for (const r of repos) {
        if (!places[r.repo].created) continue;
        const removed = yield* step.try(`worktree-${r.repo}/remove`, { returns: S.String }, removeWorktree(r, branch, run.id));
        gone.set(r.repo, removed.outcome === "done" ? "worktree removed" : `${r.worktree}, which stays: ${removed.reason}`);
      }
    }
    if (!input.parent) yield* notify(
      "notify",
      input.thread,
      run.id,
      `The epic run ${run.id} (${headline}) has ended: ${outcome}. Its work is on the branch ${branch} of each repository:\n` +
        bullets(repos.map((r) => `${r.repo}: ${gone.get(r.repo) ?? r.worktree}`)) +
        `\n\n${summary ?? ""}` +
        repos.filter((r) => !r.pull && r.comparison).map((r) => `\n\n${pairText(r.comparison)}`).join(""),
    );
    if (ctx.withheld && passes) return yield* stop(outcome);
    return { outcome, disposition, summary, branch, repos: toText(repos) }; // T3 shows the first in the row of the run
  });
