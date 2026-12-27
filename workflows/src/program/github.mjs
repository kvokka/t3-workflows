// What a run of a program tells. That is the owner notice, the status of an issue, the program's branches with a pull
// request from each, the comment that ends the program, and a question to the owner. `reporting` makes them for one run
// from its context `c`; `c.setup`, the program's places, is null until they are made.
import { wanted } from "../engine/executions.mjs";
import { publicStep } from "../engine/links.mjs";
import { notify } from "../engine/notices.mjs";
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";
import { bullets } from "../engine/text.mjs";
import { pairText, Published } from "../evidence/comparison.mjs";
import { tipOf } from "../git/source.mjs";
import { acknowledge, comment, Said, unread } from "../github/comments.mjs";
import { marker } from "../github/gh.mjs";
import { isClosed, sign } from "../github/issues.mjs";
import { delivery, draftsAgain, hasCommits, pullRequest, pullStates, push, setPulls, stillReady } from "../github/pulls.mjs";
import { questions } from "../github/questions.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { ancestor } from "../runs/ownership.mjs";
import { verifyGoal } from "./completion.mjs";
import { milestoneLinks } from "./told.mjs";

const { stop } = T3;
const S = Schema;
export const REOPEN = "Somebody closed this issue. Open it again, then use `/t3 resume` to go on.";

export const reporting = (c) => {
  const { input, run, id, branch, headline, n, issue, own, named, settings: { commands: { identity } } } = c;
  const tell = (name, text) =>
    notify(name, input.thread, run.id, `The program ${id} (${headline}), milestone ${n}: ${text}`);
  const status = (name, of, to) => step.try(name, { returns: S.String }, sign(input.project, of, { status: to }));
  // After a merge the accepted commits are already on origin. Opening drafts must not push
  // a local branch which could have moved since then. Plan previews and final edits still need a push of what the run
  // accepted last (`c.accepted`). Before that, the program's branch can hold a commit that an earlier run refused, and origin has all that one accepted.
  // It can also have the commits of a goal that got another instruction at its end.
  const known = (name, path) => Effect.gen(function* () {
    const start = (c.accepted ?? c.setup.planning)[name];
    const tip = yield* tryPromise(() => tipOf(path, branch));
    return tip && (yield* ancestor(path, start, tip)) ? tip : start;
  });
  // Before each push of more work. A person can have made a pull request ready since the last time.
  const unready = (goal) => draftsAgain(run.id, branch, [input.project, ...Object.values(c.setup.repos)], issue,
    goal && { [input.project]: goal.heads[PLATFORM], ...Object.fromEntries(Object.entries(c.setup.repos).map(([name, path]) => [path, goal.heads[name]])) });
  const branches = (tag, published, goal) =>
    Effect.gen(function* () {
      const pushed = [];
      for (const [name, path] of [[PLATFORM, input.project], ...Object.entries(c.setup.repos)]) { // an object puts a name like 1 first
        const result = yield* delivery(goal, `gh-branch-${tag}-${name}`, S.NullOr(S.String), Effect.gen(function* () {
          const head = published ? published.find((r) => r.repo === name)?.head : goal ? goal.heads[name] : yield* known(name, path);
          if (!head) return yield* Effect.fail(new Error(`Missing accepted commit for ${name}`));
          const base = c.setup.bases[name];
          // No repository gets more work while the pull request of one is ready.
          const changed = yield* (published ? hasCommits(path, head, base) : push(run.id, path, branch, base, head, unready(goal)));
          return changed ? head : null;
        }));
        pushed.push({ name, path, ...result });
      }
      return pushed;
    });
  // What the reviewer of the goal saw: the history of the milestones, with the proof of that time, and the branches.
  const unchanged = (goal, proof) => Effect.gen(function* () {
    const current = yield* milestoneLinks(input.project, issue, id, n - 1, true, identity);
    if (current.proof !== proof)
      return yield* Effect.fail(new Error(`Milestone history changed on ${issue}. Check the closing records before retrying delivery.`));
    yield* verifyGoal(c, goal);
  });
  // The program's branches on GitHub and a pull request per repository from each, a draft while the goal is not
  // reached; the list of them, for the issue, the owner notice.
  const deliver = (tag, { published, goal, shown, messages } = {}) =>
    Effect.gen(function* () {
      if (c.setup === null || (!goal && (yield* isClosed(`open-${tag}`, run.id)))) return { pulls: "" };
      const pulls = [];
      const ready = [];
      const live = (yield* branches(tag, published, goal)).filter((p) => p.outcome === "failed" || p.value);
      const list = `gh-milestones-${tag}`;
      const listed = goal || live.some((p) => p.outcome === "done") ? yield* delivery(goal, list,
        S.Struct({ urls: S.Array(S.String), done: S.Array(S.String), pairs: S.Record(S.String, Published), proof: S.String }),
        milestoneLinks(input.project, issue, id, published ? n : n - 1, !!goal, identity), READ_RETRY) : null;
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
                  before: wanted(run.id),
                  title: named,
                  draft: !goal,
                  ...(closes && { closing: issue }),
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
        pulls.push({ name, path, pair: (published || goal) && pair, ...(opened.outcome === "done" ? { url: opened.value } : { failed: publicStep(run.id, failedStep, "Pull request unavailable") }) });
      }
      if (goal) {
        // A failed delivery can resume long after review. A read saved before the
        // pause says nothing about instructions that arrived during it.
        const pending = yield* step(`gh-ready-${tag}`, { returns: Said }, Effect.gen(function* () {
          const latest = yield* unread(input.project, issue, run.id, shown);
          if (latest.comments.length) return latest;
          yield* unchanged(goal, listed.value.proof);
          yield* setPulls(run.id, branch, ready);
          // Re-read after the reactions too. An edit can race the receipt itself.
          if (messages.length) yield* acknowledge(input.project, messages);
          return latest;
        }));
        const latest = pending.comments.length || (!ready.length && !messages.length) ? pending :
          yield* step(`heard-${tag}`, { returns: Said, retry: READ_RETRY }, unread(input.project, issue, run.id, shown));
        if (latest.comments.length) {
          if (ready.length) yield* step(`gh-drafts-${tag}`, { returns: S.Void }, setPulls(run.id, branch, ready, issue));
          return { pending: latest };
        }
        if (ready.length) yield* status(`gh-status-${tag}`, issue, "In review");
      }
      const opened = pulls.filter(({ url }) => url);
      const states = !goal && opened.length ? yield* pullStates(`gh-states-${tag}`, opened) : {};
      const lines = pulls.flatMap(({ name, url, failed, pair }) => [`- \`${name}\`: ${failed ?? url}${states[url] ? ` (${states[url]})` : ""}`,
        ...(url && pair ? [`\n${pairText(pair, url.split("/pull/")[0])}\n`] : [])]);
      return { ready, proof: listed?.value.proof, pulls: `\n\n🔀 **Pull requests**\n\n${lines.join("\n") || "(none: no repository has commits)"}` };
    });
  const publish = (tag, options) => Effect.map(deliver(tag, options), (result) => result.pulls);
  // The end of the program on GitHub: the pull requests, and the list of them on the program's issue and, as its
  // result, for the notice.
  const land = (goal, note, round, shown, messages = []) =>
    Effect.gen(function* () {
      yield* step(`reviewed-heads-${round}`, { returns: S.Void, retry: READ_RETRY }, verifyGoal(c, goal));
      const { pending, ready, proof, pulls } = yield* deliver(`end-${round}`, { goal, shown, messages });
      if (pending) return { pending };
      // A retry can come long after that look at the comments and the work.
      const before = Effect.gen(function* () {
        const pending = yield* unread(input.project, issue, run.id, shown);
        if (pending.comments.length) return yield* Effect.fail(Object.assign(new Error("An instruction arrived"), { pending }));
        yield* unchanged(goal, proof);
        yield* stillReady(branch, ready);
      });
      const told = yield* step(`gh-end-${round}`, { returns: S.Struct({ pending: S.optional(Said) }) },
        Effect.catch(Effect.as(announce(true, note, pulls, before), {}), (cause) => cause.pending ? Effect.succeed({ pending: cause.pending }) : Effect.fail(cause)));
      if (told.pending && ready.length) yield* step(`gh-drafts-end-${round}`, { returns: S.Void }, setPulls(run.id, branch, ready, issue));
      return told.pending ? told : { pulls };
    });
  const ending = marker("program", id, "end", run.id);
  const announce = (goal, note, pulls, before) => comment(run.id, input.project, issue, ending,
    `## The program \`${id}\`: ${goal ? "the goal is reached" : `ended at milestone ${n}`}\n\n${goal ? "🏁" : "⏸️"} ${note}${pulls}`, before);
  const end = (reason, published, notice = publicStep(run.id, "Run details", "Program stopped")) =>
    Effect.gen(function* () {
      const pulls = published ?? (yield* publish("end"));
      yield* step.try("gh-end", { returns: S.String }, announce(false, notice, pulls));
      yield* tell("notify", `${reason}${pulls}`);
      return yield* stop(reason);
    });

  // Ends the run once somebody has closed the issue. `name`: the step of this look. `rest`: what becomes of the work.
  const endIfClosed = (name, rest = "") => Effect.flatMap(isClosed(name, run.id), (closed) => closed
    ? end(`Somebody closed ${issue}, which ends the program.${rest && ` ${rest}`} ${c.where}`, "", REOPEN) : Effect.void);
  const ask = questions(input.project, issue, run.id, input);
  const asking = (name, ...question) => Effect.andThen(endIfClosed(`open-${name}`), ask(name, ...question));
  return { tell, status, unready, publish, land, end, endIfClosed, asking };
};
