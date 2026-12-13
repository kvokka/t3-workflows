// epic: one feature built in several repositories at once, from the root repository that describes them: scouts, the
// architect's plan, the seams between the repositories, a review loop per repository, and their requests of each other.
// Nothing is merged: the run leaves the branch `epic/<id>` in the root and in each scouted repository (with `base`,
// in every one), a summary and its result.
//
//   t3 workflow start epic --key <unique> --input '{"root":"/abs/root","thread":"<id>","task":"..."}'
//
// Its design and its input: epic/README.md. What the workflows share: README.md.
import { discardCopies } from "./lib/run-files.mjs";
import { privateHandoff } from "./lib/brief.mjs";
import { versions } from "./lib/versions.mjs";
import { ARCHITECT, existingWorktree } from "./lib/sessions.mjs";
import { ASKS, cancelledPulls, forgetPulls, Issue, abandon, blockedBy, comment, madeBy, marker, questions, readIssue, sign, subIssue } from "./lib/github.mjs";
import { unseen } from "./lib/requests.mjs";
import { confirmCleanup, bullets, drainChildren, fill, findRun, invalidLimits, loopPassed, readPrompts, cancellation, pendingNotice } from "./lib/shell.mjs";
import { Config, Payload, Place } from "./lib/epic-schema.mjs";
import { awaitHandoff, release } from "./lib/ownership.mjs";
import { configOf, worktreeOf } from "./lib/epic-repos.mjs";
import { builtSeams, gapsOf, seamLines } from "./lib/epic-text.mjs";
import { finishOf } from "./lib/epic-finish.mjs";
import { planOf } from "./lib/epic-plan.mjs";
import { loopsOf, verdictOf } from "./lib/epic-loops.mjs";
import { seamsOf } from "./lib/epic-seams.mjs";
import { remember } from "./lib/resume-input.mjs";
import { READ_RETRY, step } from "./lib/step.mjs";

const { workflow, stop, title, subject, tags } = T3;
const S = Schema;

export default workflow(
  "epic",
  {
    version: versions.epic,
    payload: Payload,
    asks: ASKS,
    // A cancelled run, whose loops are cancelled with it: the issue says how the run ended and closes the issues it made,
    // and T3 keeps the cancellation notice.
    onEnd: (input, end) =>
      Effect.gen(function* () {
        yield* drainChildren(end.id);
        yield* discardCopies(end.id);
        if (end.outcome !== "cancelled") return yield* Effect.andThen(forgetPulls(end.id), release(end.id));
        yield* confirmCleanup(end.id);
        const stood = (yield* findRun({ workflow: "epic", status: "cancelled" }, (r) => r.id === end.id))?.title;
        const pulls = yield* cancelledPulls(input.root, end.id);
        const text = (private_) =>
          `## The epic \`${end.id.slice(0, 8)}\` was cancelled\n\n${cancellation(end, private_)}` +
          (stood ? ` It stood at: ${stood}.` : "") +
          `\n\nIts work stays on the branch \`epic/${end.id.slice(0, 8)}\` of each repository; nothing of it is merged. ` +
          "Cleanup closes the issues it made for its repositories." + pulls;
        if (input.thread) yield* pendingNotice("cancelled", input.thread, end.id, text(true));
        if (input.issue) yield* abandon(input.root, input.issue, marker("epic", end.id, "end", "cancelled"), madeBy("epic", end.id), text(false));
        yield* forgetPulls(end.id);
      }),
  },
  (input, run) =>
    Effect.gen(function* () {
      if (input.waited) yield* awaitHandoff(input.waited, "epic", run.id);
      const invalid = invalidLimits(input);
      if (invalid) return yield* stop(invalid);
      const id = run.id.slice(0, 8);
      const branch = `epic/${id}`;
      const read = input.issue ? yield* step.try("issue", { returns: Issue, retry: READ_RETRY }, readIssue(input.root, input.issue)) : null;
      const issue = read?.outcome === "done" ? read.value.url : null;
      const request = input.task ?? (issue ? `${read.value.title}\n\n${read.value.body}` : "");
      if (issue && !input.waited) yield* remember("epic", run.id, run.id, issue, { ...input, task: request });
      const task = [request, privateHandoff(input.begun)].filter(Boolean).join("\n\n");
      const headline = request.trim().split("\n")[0].slice(0, 70);
      const architect = input.architect ?? ARCHITECT;
      const prompts = yield* step(
        "prompts",
        { returns: S.Record(S.String, S.String), retry: READ_RETRY },
        readPrompts(new URL("./epic/", import.meta.url), [
          "scout",
          "select",
          "architect",
          "plan-review",
          "seam",
          "seam-serve",
          "seam-use",
          "seam-review",
          "repo-task",
          "summary",
        ]),
      );
      if (input.thread) yield* subject({ threadId: input.thread });
      yield* tags([input.waited?.tag ?? branch]);
      yield* title(`plan · ${headline}`);

      // What the run gathered, for the summary. All of it is rebuilt on a replay from the stored results of the steps.
      const log = [];
      const places = {}; // repository -> its worktree and base, the root as "root"
      const last = {}; // repository -> the last run of its loop
      const tickets = {}; // repository -> its sub-issue of `issue`; none when the root alone has a task
      let plan = null;
      let snapshot;
      let asked = 0; // the questions the run asked, to name them

      const finish = (disposition, outcome) =>
        finishOf(
          { input, run, id, branch, task: request, headline, issue, prompts, log, places, tickets, config, plan, snapshot, last },
          disposition,
          outcome,
        );
      const end = (reason) => Effect.gen(function* () {
        yield* finish("stopped", reason);
        return yield* stop(reason);
      });
      const asking = questions(input.root, issue, run.id, input);
      const owner = (question) => asking(`owner-${++asked}`, { ...question, title: `${question.title} · ${headline}` });

      const config = yield* step.try("config", { returns: Config, retry: READ_RETRY }, configOf(input.root, input.base));
      if (config.outcome === "failed") return yield* end(config.reason);
      if (read?.outcome === "failed") return yield* end(`the issue ${input.issue} cannot be read: ${read.reason}`);
      if (!request.trim()) return yield* end("the run has no task: give `task`, or `issue` to take it from");
      const { repos } = config.value;
      const names = Object.keys(repos);
      const about = (list) => bullets(list.map((name) => `\`${name}\`: ${repos[name].about}`));

      // The root goes first: the architect may change what the repositories share, and they read it from this worktree.
      const worktree = (name) => Effect.flatMap(
        step(
          `worktree-${name}`,
          { returns: S.Union([Place, S.Struct({ stop: S.String })]) },
          worktreeOf(repos[name].path, branch, repos[name].base, input.worktrees?.[name], { id: run.id, parent: input.waited?.run, workflow: "epic", key: input.waited?.key }),
        ),
        (place) => place.stop ? end(place.stop) : Effect.succeed(place),
      );
      places.root = yield* worktree("root");
      const inRepo = (repo) => existingWorktree(places[repo].path, branch);
      // From a `base`, a checkout shows another state than the epic's (a program's milestones are on its branch): every
      // repository gets its worktree first, for its scout, its neighbours and the stack.
      if (input.base)
        for (const name of names)
          places[name] ??= yield* worktree(name);

      const planning = yield* planOf({ input, run, branch, task, headline, issue, architect, prompts, places, worktree, inRepo, repos, names, about, owner, log });
      if (planning.stop) return yield* end(planning.stop);
      const working = planning.plan.repos.map((r) => r.repo);
      ({ plan, snapshot } = planning);
      // A criterion carries its own number, the one of the root's document of criteria: the run gives it no other.
      const criteria = bullets(plan.criteria);
      // The plan on GitHub: a comment on the epic's issue, and under it an issue in each repository with a task, blocked
      // by the issues of the repositories that serve it. A relation that GitHub refuses does not hold the work back.
      // When the root alone has a task, the epic's issue is that task's: the plan on it says all a sub-issue would.
      if (issue) {
        const alone = plan.repos.length === 1 && plan.repos[0].repo === "root";
        if (input.push !== false) yield* step.try("gh-status", { returns: S.String }, sign(input.root, issue, { status: "In progress" }));
        yield* step(
          "gh-plan",
          { returns: S.String },
          comment(input.root, issue, marker("epic", run.id, "plan"), `The plan of the epic \`${id}\`.\n\n${planning.outline}`),
        );
        for (const r of alone ? [] : plan.repos) {
          tickets[r.repo] = yield* step(
            `gh-issue-${r.repo}`,
            { returns: S.String },
            subIssue(
              repos[r.repo].path,
              issue,
              marker("epic", run.id, r.repo),
              `${r.repo}: ${plan.title}`, // the repository first: a long title is cut at its end
              `${r.task}\n\n**Done when:** ${r.done}\n\n**Seams:**\n` +
                `${seamLines(plan.seams.filter((s) => s.provider === r.repo || s.consumers.includes(r.repo)))}\n\n` +
                `The part of \`${r.repo}\` in ${issue}, built by the epic \`${id}\` on the branch \`${branch}\`.`,
            ),
          );
          yield* step.try(`gh-sign-${r.repo}`, { returns: S.String }, sign(repos[r.repo].path, tickets[r.repo], { type: "Task", status: "In progress" }));
        }
        for (const repo of alone ? [] : working) {
          const serving = [...new Set(plan.seams.filter((s) => s.consumers.includes(repo) && s.provider !== repo).map((s) => tickets[s.provider]))];
          if (serving.length > 0)
            yield* step.try(`gh-blocked-${repo}`, { returns: S.Number }, blockedBy(repos[repo].path, tickets[repo], serving));
        }
      }
      const neighbours = (repo) =>
        bullets([
          ...(repo === "root" ? [] : [`the root (what the repositories share): \`${places.root.path}\``]),
          ...names
            .filter((name) => name !== repo && name !== "root")
            .map((name) => {
              const where = places[name] ? `\`${places[name].path}\`` : `read only commit ${repos[name].base} in \`${repos[name].path}\``;
              return `\`${name}\` (${repos[name].about}): ${where}${working.includes(name) ? "" : ", not part of this epic"}`;
            }),
        ]);

      const { rulesFor, wave, settle, reconcile } = yield* loopsOf({ input, run, id, branch, issue, headline, plan, snapshot, repos, places, last, tickets, working, owner, log, end });

      const seams = yield* seamsOf({ input, run, task, headline, branch, issue, plan, repos, places, inRepo, criteria, neighbours, rulesFor, prompts, log, end });
      if (seams.length > 0) log.push(`# The seams\n\n${builtSeams(seams)}`);

      const failed = yield* wave(
        "build",
        Object.fromEntries(
          plan.repos.map((r) => [
            r.repo,
            fill(prompts["repo-task"], {
              title: plan.title,
              task: request,
              criteria,
              repo: r.repo,
              own: r.task,
              done: r.done,
              seams: builtSeams(seams, r.repo),
              neighbours: neighbours(r.repo),
            }),
          ]),
        ),
        { gaps: Object.fromEntries(working.map((repo) => [repo, gapsOf(seams, repo)])) },
      );
      if (!(yield* settle("build", failed))) return yield* end("the owner ended the run after the loops");
      const rows = yield* reconcile("build");
      const stray = rows.filter((q) => !q.answer);
      if (stray.length > 0)
        log.push(`# Requests left without an answer\n\n${bullets(stray.map((q) => `\`${q.from}\` to \`${q.to}\`: ${q.need} (${q.why})`))}`);

      const idle = working.flatMap((repo) => unseen(rows, repo));
      if (idle.length > 0)
        log.push(`# Answers not acted on\n\n${bullets(idle.map((q) => `\`${q.from}\` asked \`${q.to}\`: ${q.need}. Its answer, ${q.answer.status}: ${q.answer.note}`))}`);

      const open = working.filter((repo) => !loopPassed(last[repo].result));
      return yield* finish(...verdictOf(open, rows));
    }),
);
