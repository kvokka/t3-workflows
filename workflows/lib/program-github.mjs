// What a run of a program tells (program.mjs): the thread that started it, the status of an issue, the program's
// branches with a pull request from each, the comment that ends the program, and a question to the owner. `reporting`
// makes them for one run from its context `c`; `c.setup`, the program's places, is null until they are made.
import { comment, doneUnder, marker, ofRepo, pullRequest, push, question, sign, subIssues } from "./github.mjs";
import { exec } from "./shell.mjs";

const { step, ask, stop } = T3;
const S = Schema;

export const reporting = (c) => {
  const { input, run, id, branch, headline, n, issue, own, named } = c;
  // shortcut: T3 tells no thread that a run it started has ended, so the run writes to it itself; drop this once
  // T3 does.
  const tell = (name, text) =>
    input.thread
      ? step(
          name,
          { returns: S.Number },
          Effect.map(
            exec("t3", [
              "thread",
              "send",
              input.thread,
              `The program ${id} (${headline}), milestone ${n}: ${text}\n\nGive the owner this, in the language you speak with them; do nothing else.`,
            ]),
            (r) => r.code,
          ),
        )
      : Effect.void;
  const status = (name, of, to) => (of ? step.try(name, { returns: S.String }, sign(input.root, of, { status: to })) : Effect.void);
  // The program's branches on GitHub, where they have commits. A failure is told at the end and holds nothing back.
  const pushAll = (tag) =>
    Effect.gen(function* () {
      const pushed = [];
      // epic.json may name the root itself, as `root`: it is pushed once.
      for (const [name, path] of Object.entries({ root: input.root, ...c.setup.repos }))
        pushed.push({ name, path, ...(yield* step.try(`gh-push-${tag}-${name}`, { returns: S.Boolean }, push(path, branch, input.base ?? "HEAD"))) });
      return pushed;
    });
  // The program's branches on GitHub and a pull request per repository from each, a draft while the goal is not
  // reached; the list of them, for the issue, the owner and the thread.
  const publish = (tag, reached) =>
    Effect.gen(function* () {
      if (issue === null || c.setup === null) return "";
      const pulls = [];
      const live = (yield* pushAll(tag)).filter((p) => p.outcome === "failed" || p.value);
      const listed = yield* step.try(`gh-milestones-${tag}`, { returns: S.Array(S.String) }, subIssues(input.root, issue));
      const milestones = listed.outcome === "done" ? listed.value.map((url) => `- ${url}`).join("\n") : "";
      // The merge of a pull request closes the program's issue only when it lands the whole program: the goal
      // reached, one pull request, and an issue that is the program's own. Until then no body holds a word
      // that closes it, so a merge midway, or of one repository of several, leaves it open.
      const closes = reached && own && live.length === 1;
      // Each pull request closes, and so links, the issues of its own repository that the merged milestones closed.
      const done = yield* step.try(`gh-done-${tag}`, { returns: S.Array(S.String) }, doneUnder(input.root, issue));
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

  // A question that stops the program, put on its issue too: GitHub tells the owner of it. The answer is given in
  // T3; a comment there does not answer it. `private_` is added to the question in T3 alone.
  const asking = (name, spec, private_ = "") =>
    Effect.gen(function* () {
      if (issue) yield* step.try(`gh-${name}`, { returns: S.String }, question(input.root, issue, run.id, name, spec));
      return yield* ask(name, private_ ? { ...spec, data: { ...spec.data, question: `${spec.data.question}\n\n${private_}` } } : spec);
    });
  return { tell, status, publish, land, end, asking };
};
