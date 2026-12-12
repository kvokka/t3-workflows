// What a run of a program tells (program.mjs): the thread that started it, the status of an issue, the program's
// branches with a pull request from each, the comment that ends the program, and a question to the owner. `reporting`
// makes them for one run from its context `c`; `c.setup`, the program's places, is null until they are made.
import { comment, doneUnder, hasCommits, marker, ofRepo, pullRequest, push, questions, sign, subIssues } from "./github.mjs";
import { bullets, notify } from "./shell.mjs";
import { READ_RETRY, step } from "./step.mjs";

const { stop } = T3;
const S = Schema;

export const reporting = (c) => {
  const { input, run, id, branch, headline, n, issue, own, named } = c;
  // shortcut: T3 tells no thread that a run it started has ended, so the run writes to it itself; drop this once
  // T3 does.
  const tell = (name, text) =>
    notify(name, input.thread, `The program ${id} (${headline}), milestone ${n}: ${text}`);
  const status = (name, of, to) => (of ? step.try(name, { returns: S.String }, sign(input.root, of, { status: to })) : Effect.void);
  // After a merge the accepted commits are already on origin. Opening drafts must not push
  // a local branch which could have moved since then. Plan previews and final edits still need a push.
  const branches = (tag, published) =>
    Effect.gen(function* () {
      const pushed = [];
      // epic.json may name the root itself, as `root`: it is pushed once.
      for (const [name, path] of Object.entries({ root: input.root, ...c.setup.repos })) {
        const base = input.base ?? "HEAD";
        const check = published ? hasCommits(path, `refs/heads/${branch}`, base) : push(path, branch, base);
        const result = yield* step.try(`gh-branch-${tag}-${name}`, { returns: S.Boolean }, check);
        pushed.push({ name, path, ...result });
      }
      return pushed;
    });
  // The program's branches on GitHub and a pull request per repository from each, a draft while the goal is not
  // reached; the list of them, for the issue, the owner and the thread.
  const publish = (tag, reached, { published = false } = {}) =>
    Effect.gen(function* () {
      if (issue === null || c.setup === null) return "";
      const pulls = [];
      const live = (yield* branches(tag, published)).filter((p) => p.outcome === "failed" || p.value);
      const listed = yield* step.try(`gh-milestones-${tag}`, { returns: S.Array(S.String), retry: READ_RETRY }, subIssues(input.root, issue));
      const milestones = listed.outcome === "done" ? bullets(listed.value) : "";
      // The merge of a pull request closes the program's issue only when it lands the whole program: the goal
      // reached, one pull request, and an issue that is the program's own. Until then no body holds a word
      // that closes it, so a merge midway, or of one repository of several, leaves it open.
      const closes = reached && own && live.length === 1;
      // Each pull request closes, and so links, the issues of its own repository that the merged milestones closed.
      const done = yield* step.try(`gh-done-${tag}`, { returns: S.Array(S.String), retry: READ_RETRY }, doneUnder(input.root, issue));
      for (const { name, path, outcome, reason } of live) {
        const opened =
          outcome === "failed"
            ? { outcome, reason }
            : yield* step.try(
                `gh-pull-${tag}-${name}`,
                { returns: S.String },
                Effect.flatMap(ofRepo(path, done.outcome === "done" ? done.value : []), (mine) =>
                  pullRequest(path, branch, {
                    title: named,
                    draft: !reached,
                    body:
                      `What the program \`${id}\` built in this repository: its branch holds the milestones merged so far.\n\n` +
                      (milestones ? `The milestones of the program:\n\n${milestones}\n\n` : "") +
                      mine.map((url) => `Closes ${url}\n`).join("") +
                      `${mine.length ? "\n" : ""}${closes ? "Closes" : "Part of"} ${issue}.`,
                  }),
                ),
              );
        pulls.push(`- \`${name}\`: ${opened.outcome === "done" ? opened.value : `no pull request: ${opened.reason}`}`);
      }
      return `\n\n🔀 **Pull requests${reached ? "" : " (drafts)"}**\n\n${pulls.join("\n") || "(none: no repository has commits)"}`;
    });
  // The end of the program on GitHub: the pull requests, and the list of them on the program's issue and, as its
  // result, for the thread.
  const land = (reached, note) =>
    Effect.gen(function* () {
      if (issue === null || c.setup === null) return "";
      const list = yield* publish("end", reached);
      if (reached) yield* status("gh-status-end", issue, "In review");
      yield* step.try(
        "gh-end",
        { returns: S.String },
        comment(
          input.root,
          issue,
          marker("program", id, "end", run.id),
          `## The program \`${id}\`: ${reached ? "the goal is reached" : `ended at milestone ${n}`}\n\n${reached ? "🏁" : "⏸️"} ${note}${list}`,
        ),
      );
      return list;
    });
  const end = (reason) =>
    Effect.flatMap(land(false, reason), (pulls) => Effect.flatMap(tell("notify", `${reason}${pulls}`), () => stop(reason)));

  const asking = questions(input.root, issue, run.id, input);
  return { tell, status, publish, land, end, asking };
};
