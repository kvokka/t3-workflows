// epic: one feature built in several repositories at once, from the root repository that describes them: scouts, the
// architect's plan, the seams between the repositories, a review loop per repository, and their requests of each other.
// Nothing is merged: the run leaves the branch `epic/<id>` in the root and in each repository with a task (with `base`,
// in every one), a summary and its result.
//
//   t3 workflow start epic --key <unique> --input '{"root":"/abs/root","thread":"<id>","task":"..."}'
//
// Its design and its input: epic/README.md. What the workflows share: README.md.
import { ARCHITECT, QUIET, existingWorktree } from "./lib/sessions.mjs";
import { Issue, abandon, blockedBy, comment, madeBy, marker, questions, readIssue, sign, subIssue } from "./lib/github.mjs";
import { Board, board, unseen } from "./lib/requests.mjs";
import { LOOP, bullets, fill, loopPassed, readPrompts, send, signalParent } from "./lib/shell.mjs";
import { Config, Digest, Payload, Place, SCOUT, SCOUT_TIMEOUT } from "./lib/epic-schema.mjs";
import { configOf, worktreeOf } from "./lib/epic-repos.mjs";
import { seamFiles, seamLines } from "./lib/epic-text.mjs";
import { finishOf } from "./lib/epic-finish.mjs";
import { planOf } from "./lib/epic-plan.mjs";
import { loopsOf, verdictOf } from "./lib/epic-loops.mjs";
import { seamsOf } from "./lib/epic-seams.mjs";

const { workflow, step, agent, stop, title, subject } = T3;
const S = Schema;

export default workflow(
  "epic",
  {
    version: 24,
    payload: Payload,
    asks: { owner: "Question of an epic" },
    // A cancelled run cleans up after itself: the loops are runs of their own, which T3 does not cancel with the epic;
    // and the issue says how the run ended and closes the issues it made, the thread hears of it.
    onEnd: (input, end) =>
      Effect.gen(function* () {
        if (end.outcome === "cancelled") {
          for (const loop of yield* T3.runs({ workflow: LOOP, keyPrefix: `${end.id}/` }))
            if (loop.endedAt === null) yield* T3.cancel(loop.id, `the epic run ${end.id} was cancelled`);
          const stood = (yield* T3.runs({ workflow: "epic" })).find((r) => r.id === end.id)?.title;
          const text =
            `## The epic \`${end.id.slice(0, 8)}\` was cancelled\n\n${end.reason ?? "No reason was given."}` +
            (stood ? ` It stood at: ${stood}.` : "") +
            `\n\nIts work stays on the branch \`epic/${end.id.slice(0, 8)}\` of each repository; nothing of it is merged. ` +
            "The issues it made for its repositories are closed.";
          yield* signalParent(input.parent, end);
          if (input.issue) yield* abandon(input.root, input.issue, marker("epic", end.id, "ended"), madeBy("epic", end.id), text);
          // Last: a send that fails fails the `onEnd`, which T3 shows, and its next try sends only this again.
          if (input.thread) yield* send(input.thread, text);
          return;
        }
        yield* signalParent(input.parent, end);
      }),
  },
  (input, run) =>
    Effect.gen(function* () {
      const id = run.id.slice(0, 8);
      const branch = `epic/${id}`;
      const read = input.issue ? yield* step.try("issue", { returns: Issue }, readIssue(input.root, input.issue)) : null;
      const issue = read?.outcome === "done" ? read.value.url : null;
      const task = input.task ?? (issue ? `${read.value.title}\n\n${read.value.body}` : "");
      const headline = task.trim().split("\n")[0].slice(0, 70);
      const architect = input.architect ?? ARCHITECT;
      const prompts = yield* step(
        "prompts",
        { returns: S.Record(S.String, S.String) },
        readPrompts(new URL("./epic/", import.meta.url), [
          "scout",
          "architect",
          "plan-review",
          "seam",
          "seam-review",
          "repo-task",
          "summary",
        ]),
      );
      if (input.thread) yield* subject({ threadId: input.thread });
      yield* title(`plan · ${headline}`);

      // What the run gathered, for the summary. All of it is rebuilt on a replay from the stored results of the steps.
      const log = [];
      const places = {}; // repository -> its worktree and base, the root as "root"
      const last = {}; // repository -> the last run of its loop
      const tickets = {}; // repository -> its sub-issue of `issue`; none when the root alone has a task
      let plan = null;
      let asked = 0; // the questions the run asked, to name them

      const finish = (disposition, outcome) =>
        finishOf(
          { input, run, id, branch, task, headline, issue, prompts, log, places, tickets, config, plan },
          disposition,
          outcome,
        );
      const end = (reason) => Effect.gen(function* () {
        if (issue && !plan)
          yield* step.try(
            "gh-end",
            { returns: S.String },
            comment(input.root, issue, marker("epic", run.id, "end"), `The epic \`${id}\` stopped: ${reason}`),
          );
        yield* finish("stopped", reason);
        return yield* stop(reason);
      });
      const asking = questions(input.root, issue, run.id, input);
      const owner = (what, text, choices) =>
        asking(`owner-${++asked}`, { title: `${what} · ${headline}`, kind: "owner", data: { question: text }, choices });

      const config = yield* step.try("config", { returns: Config }, configOf(input.root));
      if (config.outcome === "failed") return yield* end(config.reason);
      if (read?.outcome === "failed") return yield* end(`the issue ${input.issue} cannot be read: ${read.reason}`);
      if (!task.trim()) return yield* end("the run has no task: give `task`, or `issue` to take it from");
      const { repos } = config.value;
      const names = Object.keys(repos);
      const about = (list) => bullets(list.map((name) => `\`${name}\`: ${repos[name].about}`));

      // The root goes first: the architect may change what the repositories share, and they read it from this worktree.
      const worktree = (name, repo) => Effect.flatMap(
        step(
          `worktree-${name}`,
          { returns: S.Union([Place, S.Struct({ stop: S.String })]) },
          worktreeOf(repo, branch, input.base, input.worktrees?.[name]),
        ),
        (place) => place.stop ? end(place.stop) : Effect.succeed(place),
      );
      places.root = yield* worktree("root", input.root);
      const inRepo = (repo) => existingWorktree(places[repo].path, branch);
      // From a `base`, a checkout shows another state than the epic's (a program's milestones are on its branch): every
      // repository gets its worktree first, for its scout, its neighbours and the stack.
      if (input.base)
        for (const name of names)
          places[name] ??= yield* worktree(name, repos[name].path);

      // shortcut: every repository of epic.json is scouted; let the architect name the candidates first once a root
      // has more repositories than a feature touches.
      const digests = yield* Effect.all(
        names.map((name) =>
          agent.try(`scout-${name}`, {
            project: repos[name].path,
            ...(places[name] ? { workspace: inRepo(name) } : {}),
            model: input.scout ?? SCOUT,
            title: `${headline} · scout ${name}`,
            timeout: SCOUT_TIMEOUT,
            quiet: QUIET,
            returns: Digest,
            brief: fill(prompts.scout, { task, repo: name, about: repos[name].about, others: about(names.filter((n) => n !== name)), root: places.root.path, quiet: QUIET }),
          }),
        ),
        { concurrency: "unbounded" },
      );
      const scouted = names
        .map((name, i) =>
          digests[i].outcome === "done"
            ? `### \`${name}\`${digests[i].value.involved ? "" : " (its scout holds it is not involved)"}\n${digests[i].value.digest}`
            : `### \`${name}\`\n(no digest: ${digests[i].reason})`,
        )
        .join("\n\n");

      const planning = yield* planOf({ input, run, id, branch, task, headline, issue, architect, prompts, places, inRoot: inRepo("root"), names, about, scouted, owner, log });
      if (planning.stop) return yield* end(planning.stop);
      const working = planning.plan.repos.map((r) => r.repo);
      for (const repo of working)
        places[repo] ??= yield* worktree(repo, repos[repo].path);
      plan = planning.plan;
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
            .map((name) => `\`${name}\` (${repos[name].about}): \`${places[name]?.path ?? repos[name].path}\`${working.includes(name) ? "" : ", not part of this epic"}`),
        ]);

      const { rulesFor, wave, settle, reconcile } = yield* loopsOf({ input, run, id, branch, issue, headline, plan, repos, places, last, tickets, working, owner, log, end });

      const seams = yield* seamsOf({ input, run, task, headline, branch, issue, plan, repos, places, inRepo, criteria, neighbours, rulesFor, prompts, log, end });
      const seamText = (repo) =>
        seams
          .filter((s) => s.provider === repo || s.consumers.includes(repo))
          .map(
            (s) =>
              `### \`${s.provider}\` serves ${s.consumers.map((c) => `\`${c}\``).join(", ")}\n${s.need}\n\nAs built: ${s.summary}\n\n` +
              `The files of the seam, in the worktree of \`${s.provider}\`:\n${seamFiles(s.files)}` +
              (s.gaps.length > 0 ? `\n\nWhat the users lacked at first, given to \`${s.provider}\` since:\n${bullets(s.gaps)}` : "") +
              (s.open.length > 0
                ? `\n\nWhat the users still lack after its review, not given yet; the repository that lacks it makes it a request to \`${s.provider}\`:\n${bullets(s.open)}`
                : ""),
          )
          .join("\n\n") || "(none: this repository shares no interface in this epic)";
      if (seams.length > 0) log.push(`# The seams\n\n${working.map((repo) => `## Seen from \`${repo}\`\n\n${seamText(repo)}`).join("\n\n")}`);

      const failed = yield* wave(
        "build",
        Object.fromEntries(
          plan.repos.map((r) => [
            r.repo,
            fill(prompts["repo-task"], {
              title: plan.title,
              task,
              criteria,
              repo: r.repo,
              own: r.task,
              done: r.done,
              seams: seamText(r.repo),
              neighbours: neighbours(r.repo),
            }),
          ]),
        ),
        input.rounds,
      );
      if (!(yield* settle("build", failed))) return yield* end("the owner ended the run after the loops");
      yield* reconcile("build");

      const rows = yield* step("board-end", { returns: Board }, board(id));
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
