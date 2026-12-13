// What a run of a program tells (program.mjs): the owner notice, the status of an issue, the program's
// branches with a pull request from each, the comment that ends the program, and a question to the owner. `reporting`
// makes them for one run from its context `c`; `c.setup`, the program's places, is null until they are made.
import { Said, acknowledge, unread, comment, delivery, hasCommits, marker, pullRequest, push, questions, setPulls, sign } from "./github.mjs";
import { milestoneLinks } from "./program-told.mjs";
import { Published, pairText } from "./comparison.mjs";
import { verifyGoal } from "./program-completion.mjs";
import { bullets, git, notify, publicStep } from "./shell.mjs";
import { READ_RETRY, step } from "./step.mjs";

const { stop } = T3;
const S = Schema;

export const reporting = (c) => {
  const { input, run, id, branch, headline, n, issue, own, named } = c;
  const tell = (name, text) =>
    notify(name, input.thread, run.id, `The program ${id} (${headline}), milestone ${n}: ${text}`);
  const status = (name, of, to) => (of ? step.try(name, { returns: S.String }, sign(input.root, of, { status: to })) : Effect.void);
  // After a merge the accepted commits are already on origin. Opening drafts must not push
  // a local branch which could have moved since then. Plan previews and final edits still need a push.
  const branches = (tag, published, goal) =>
    Effect.gen(function* () {
      const pushed = [];
      // epic.json may name the root itself, as `root`: it is pushed once.
      for (const [name, path] of Object.entries({ root: input.root, ...c.setup.repos })) {
        const result = yield* delivery(goal, `gh-branch-${tag}-${name}`, S.NullOr(S.String), Effect.gen(function* () {
          const head = published ? published.find((r) => r.repo === name)?.head :
            goal ? goal.heads[name] : yield* git(path, "rev-parse", `refs/heads/${branch}`);
          if (!head) return yield* Effect.fail(new Error(`Missing accepted commit for ${name}`));
          const base = c.setup.bases[name];
          const changed = yield* (published ? hasCommits(path, head, base) : push(path, branch, base, head));
          return changed ? head : null;
        }));
        pushed.push({ name, path, ...result });
      }
      return pushed;
    });
  // The program's branches on GitHub and a pull request per repository from each, a draft while the goal is not
  // reached; the list of them, for the issue, the owner notice.
  const deliver = (tag, { published, goal, shown, messages } = {}) =>
    Effect.gen(function* () {
      if (issue === null || c.setup === null) return { pulls: "" };
      const pulls = [];
      const ready = [];
      const live = (yield* branches(tag, published, goal)).filter((p) => p.outcome === "failed" || p.value);
      const list = `gh-milestones-${tag}`;
      const listed = goal || live.some((p) => p.outcome === "done") ? yield* delivery(goal, list,
        S.Struct({ urls: S.Array(S.String), done: S.Array(S.String), pairs: S.Record(S.String, Published), proof: S.String }),
        milestoneLinks(input.root, issue, id, published ? n : n - 1, !!goal), READ_RETRY) : null;
      if (listed?.outcome === "failed")
        return { pulls: `\n\n🔀 ${publicStep(run.id, list, "Milestones unavailable. Draft pull requests left unchanged")}` };
      const { urls, done, pairs = {} } = listed?.value ?? { urls: [], done: [] };
      const milestones = bullets(urls);
      // The merge of a pull request closes the program's issue only when it lands the whole program: the goal
      // reached, one pull request, and an issue that is the program's own. Until then no body holds a word
      // that closes it, so a merge midway, or of one repository of several, leaves it open.
      const closes = goal && own && live.length === 1;
      // Each pull request closes, and so links, the issues of its own repository that the merged milestones closed.
      for (const { name, path, outcome, value: head } of live) {
        const pair = Object.hasOwn(pairs, name) && pairs[name];
        const opened =
          outcome === "failed"
            ? { outcome }
            : yield* delivery(
                goal, `gh-pull-${tag}-${name}`, S.String,
                pullRequest(path, branch, head, {
                  title: named,
                  draft: !goal,
                  body: (repo) => {
                    const mine = done.filter((u) => u.startsWith(`${repo}/issues/`));
                    return `What the program \`${id}\` built in this repository: its branch holds the milestones merged so far.\n\n` +
                      (pair ? pairText(pair, repo) + "\n\n" : "") +
                      (milestones ? `The milestones of the program:\n\n${milestones}\n\n` : "") +
                      mine.map((url) => `Closes ${url}\n`).join("") +
                      `${mine.length ? "\n" : ""}${closes ? "Closes" : "Part of"} ${issue}.`;
                  },
                }),
              );
        if (goal) ready.push({ path, head, url: opened.value });
        const failedStep = outcome === "failed" ? `gh-branch-${tag}-${name}` : `gh-pull-${tag}-${name}`;
        pulls.push(`- \`${name}\`: ${opened.outcome === "done" ? opened.value : publicStep(run.id, failedStep, "Pull request unavailable")}`);
        if (pair && opened.outcome === "done" && (published || goal))
          pulls.push("\n" + pairText(pair, opened.value.split("/pull/")[0]) + "\n");
      }
      if (goal) {
        // A failed delivery can resume long after review. A read saved before the
        // pause says nothing about instructions that arrived during it.
        const pending = yield* step(`gh-ready-${tag}`, { returns: Said }, Effect.gen(function* () {
          const latest = yield* unread(input.root, issue, run.id, shown);
          if (latest.comments.length) return latest;
          const current = yield* milestoneLinks(input.root, issue, id, n - 1, true);
          if (current.proof !== listed.value.proof)
            return yield* Effect.fail(new Error(`Milestone history changed on ${issue}. Check the closing records before retrying delivery.`));
          yield* verifyGoal(c, goal);
          yield* setPulls(run.id, branch, ready);
          // Re-read after the reactions too. An edit can race the receipt itself.
          if (messages.length) yield* acknowledge(input.root, messages);
          return latest;
        }));
        const latest = pending.comments.length || (!ready.length && !messages.length) ? pending :
          yield* step(`heard-${tag}`, { returns: Said, retry: READ_RETRY }, unread(input.root, issue, run.id, shown));
        if (latest.comments.length) {
          if (ready.length) yield* step(`gh-drafts-${tag}`, { returns: S.Void }, setPulls(run.id, branch, ready, issue));
          return { pending: latest };
        }
        if (ready.length) yield* status("gh-status-end", issue, "In review");
      }
      return { pulls: `\n\n🔀 **Pull requests${goal ? "" : " (drafts)"}**\n\n${pulls.join("\n") || "(none: no repository has commits)"}` };
    });
  const publish = (tag, options) => Effect.map(deliver(tag, options), (result) => result.pulls);
  // The end of the program on GitHub: the pull requests, and the list of them on the program's issue and, as its
  // result, for the notice.
  const land = (goal, note, round, shown, messages = []) =>
    Effect.gen(function* () {
      yield* step(`reviewed-heads-${round}`, { returns: S.Void, retry: READ_RETRY }, verifyGoal(c, goal));
      if (issue === null || c.setup === null) return { pulls: "" };
      const result = yield* deliver(`end-${round}`, { goal, shown, messages });
      if (!result.pending) yield* announce(true, note, result.pulls);
      return result;
    });
  const announce = (goal, note, pulls) =>
    step.try(
      "gh-end",
      { returns: S.String },
      comment(
        input.root,
        issue,
        marker("program", id, "end", run.id),
        `## The program \`${id}\`: ${goal ? "the goal is reached" : `ended at milestone ${n}`}\n\n${goal ? "🏁" : "⏸️"} ${note}${pulls}`,
      ),
    );
  const end = (reason, published, notice = publicStep(run.id, "Run details", "Program stopped")) =>
    Effect.gen(function* () {
      const pulls = published ?? (yield* publish("end"));
      if (issue && c.setup) yield* announce(false, notice, pulls);
      yield* tell("notify", `${reason}${pulls}`);
      return yield* stop(reason);
    });

  const asking = questions(input.root, issue, run.id, input);
  return { tell, status, publish, land, end, asking };
};
