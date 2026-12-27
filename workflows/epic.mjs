// epic: one feature built in several repositories at once, from the platform repository that names them. It runs
// scouts, the architect's plan, the seams between the repositories, a review loop per repository, and their requests of
// each other. Nothing is merged: the run leaves the branch `epic/<id>` in the platform and in each scouted repository
// (with `base`, in every one), a summary and its result.
//
//   t3 workflow start epic --key <unique> --input '{"project":"/abs/platform","thread":"<id>","task":"..."}'
//
// How it works and its input: docs/epic.md.
import { wanted } from "./src/engine/executions.mjs";
import { cancellation, forgetAddress } from "./src/engine/links.mjs";
import { pendingNotice } from "./src/engine/notices.mjs";
import { FAN_OUT } from "./src/engine/slots.mjs";
import { READ_RETRY, step, tryPromise } from "./src/engine/step.mjs";
import { bullets, fill } from "./src/engine/text.mjs";
import { versions } from "./src/engine/versions.mjs";
import { configOf } from "./src/epic/config.mjs";
import { closedOutcome, finishOf } from "./src/epic/finish.mjs";
import { loopsOf, verdictOf } from "./src/epic/loops.mjs";
import { planOf } from "./src/epic/plan.mjs";
import { Config, EpicInput, Payload, Place, treeOf } from "./src/epic/schema.mjs";
import { seamsOf } from "./src/epic/seams.mjs";
import { builtSeams, gapsOf, neighboursOf, seamLines } from "./src/epic/text.mjs";
import { comment } from "./src/github/comments.mjs";
import { marker } from "./src/github/gh.mjs";
import { abandon, blockedBy, isClosed, readRequest, Request, requested, sign, subIssue, untrusted, watchIssue } from "./src/github/issues.mjs";
import { cancelledPulls, forgetPulls } from "./src/github/pulls.mjs";
import { ASKS, questions } from "./src/github/questions.mjs";
import { keepInput, remember } from "./src/github/saved-input.mjs";
import { unseen } from "./src/loop/board.mjs";
import { accessOf, hostOf } from "./src/project/host.mjs";
import { PLATFORM } from "./src/project/platform.mjs";
import { checkPresets, sessionsIn } from "./src/project/principles.mjs";
import { checkReaders } from "./src/project/reader.mjs";
import { writeRefs } from "./src/project/refs.mjs";
import { asLeft, awaitHandoff, onBranch, release, whileThere } from "./src/runs/ownership.mjs";
import { invalidLimits, loopPassed } from "./src/runs/results.mjs";
import { EPIC, findRun, finishWork } from "./src/runs/runs.mjs";
import { worktreeOf } from "./src/runs/worktrees.mjs";
import { existingWorktree } from "./src/sessions/limits.mjs";
import { readPrompts } from "./src/sessions/prompts.mjs";
import { presetOf, ROLES_OF } from "./src/settings/roles.mjs";
import { forgetSettings, settingsOf } from "./src/settings/run.mjs";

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
        yield* finishWork(end, { children: true });
        if (end.outcome !== "cancelled") {
          forgetAddress(end.id);
          yield* forgetPulls(end.id);
          yield* release(end.id);
          return yield* forgetSettings(end.id);
        }
        const stood = (yield* findRun({ workflow: "epic", status: "cancelled" }, (r) => r.id === end.id))?.title;
        const pulls = yield* cancelledPulls(input.project, end.id);
        const text = (private_) =>
          `## The epic \`${end.id.slice(0, 8)}\` was cancelled\n\n${cancellation(end, private_)}` +
          (stood ? ` It stood at: ${stood}.` : "") +
          `\n\nIts work stays on the branch \`epic/${end.id.slice(0, 8)}\` of each repository, and the epic itself merges nothing. ` +
          "Cleanup closes the issues it made for its repositories." + pulls;
        if (input.thread && !input.parent) yield* pendingNotice("cancelled", input.thread, end.id, text(true));
        if (input.issue) yield* abandon(end.id, input.project, input.issue, marker("epic", end.id, "end", "cancelled"), end.id, text(false));
        yield* forgetPulls(end.id);
        yield* forgetSettings(end.id);
        forgetAddress(end.id); // last: the texts above link to it
      }),
  },
  (input, run) =>
    Effect.gen(function* () {
      const { parent } = input;
      if (parent) yield* awaitHandoff(parent, EPIC, run.id);
      const settings = yield* settingsOf(input, run, ROLES_OF[EPIC]);
      const invalid = invalidLimits(input);
      if (invalid) return yield* stop(invalid);
      // This machine or GitHub can lack something, and the next epic needs the input all the same.
      if (input.issue && !parent) yield* keepInput("keep-request", { workflow: EPIC, id: run.id, run: run.id, issue: input.issue }, EpicInput, input);
      const pushes = !!input.issue && input.push !== false;
      const host = parent ? null : yield* step.try("host", { returns: S.String },
        hostOf([input.project], { github: !!input.issue, pushes, run: run.id, identity: settings.commands.identity }));
      const lacking = host?.outcome === "failed" ? host.reason : "";
      const id = run.id.slice(0, 8);
      const branch = `epic/${id}`;
      const read = input.issue ? yield* step.try("issue", { returns: Request, retry: READ_RETRY }, readRequest(input.project, input.issue)) : null;
      const issue = read?.outcome === "done" ? read.value.url : null;
      const request = input.task ?? (issue && read.value.text) ?? "";
      const people = issue && input.task === undefined ? read.value.people : input.writers;
      if (issue && !parent && request) yield* remember({ workflow: EPIC, id: run.id, run: run.id, issue }, EpicInput,
        { ...input, task: request, writers: people }, settings, !!lacking);
      const headline = request.trim().split("\n")[0].slice(0, 70);
      const prompts = yield* step(
        "prompts",
        { returns: S.Record(S.String, S.String), retry: READ_RETRY },
        readPrompts("epic", [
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
        ], settings.language),
      );
      if (input.thread && !parent) yield* subject({ threadId: input.thread });
      yield* tags([parent?.tag ?? branch]);
      yield* title(`plan · ${headline}`);

      // What the run gathered, for the summary. All of it is rebuilt on a replay from the stored results of the steps.
      const log = [];
      const places = {}; // repository -> its worktree, base and creator
      const last = {}; // repository -> the last run of its loop
      const tickets = {}; // repository -> its sub-issue of `issue`; none when the platform alone has a task
      let asked = 0; // the questions the run asked, to name them

      const end = (reason) => Effect.gen(function* () {
        yield* finishOf(ctx, "stopped", reason);
        return yield* stop(reason);
      });
      const asking = questions(input.project, issue, run.id, input);
      const owner = (question, details) => Effect.gen(function* () {
        const name = `owner-${++asked}`;
        yield* ctx.endIfClosed(`open-${name}`);
        return yield* asking(name, { ...question, title: `${question.title} · ${headline}` }, details);
      });
      const inRepo = (repo) => existingWorktree(places[repo].path, branch);
      // What the phases share, each taking what it needs. The repositories join it once their map is read, the plan
      // once it is approved. `wish`: the task in a brief, where it is the text of the issue.
      const ctx = { input, run, settings, id, branch, task: request, headline, issue, lacking, prompts, log, places, last, tickets, owner, end, inRepo,
        wish: requested(input.project, run.id, { issue, people, text: request }) };

      // Whoever closes the issue ends the epic. For the milestone of a program that is the issue of the program.
      const root = parent ? parent.issue : issue;
      if (root) watchIssue(run.id, input.project, root);
      ctx.closed = (name) => root ? isClosed(name, run.id) : Effect.succeed(false);
      const endIfClosed = ctx.endIfClosed = (name) => Effect.gen(function* () {
        ctx.withheld = yield* ctx.closed(name);
        if (ctx.withheld) return yield* end(closedOutcome(root));
      });
      ctx.root = root;
      if (lacking) return yield* end(lacking);
      yield* endIfClosed("open");
      const config = yield* step.try("config", { returns: Config, retry: READ_RETRY, asks: true }, configOf(input.project, input.base, parent?.heads, run.id));
      if (config.outcome === "failed") return yield* end(config.reason);
      if (read?.outcome === "failed") return yield* end(`the issue ${input.issue} cannot be read: ${read.reason}`);
      if (!request.trim())
        return yield* end(issue && input.task === undefined && read.value.text === null ? untrusted(read.value) : "the run has no task: give `task`, or `issue` to take it from");
      const { repos } = config.value;
      const names = Object.keys(repos), astray = Object.keys(input.worktrees ?? {}).filter((name) => !names.includes(name));
      if (astray.length) return yield* end(`\`worktrees\` has ${astray.join(", ")}, and the repositories of the epic are ${names.join(", ")}`);
      // The plan can give any of them a task, and it costs sessions. The step `host` has tried the platform.
      const access = parent ? null : yield* step.try("access", { returns: S.String, asks: true }, accessOf(names.filter((name) => name !== PLATFORM).map((name) => repos[name].path), { pushes, run: run.id }));
      if (access?.outcome === "failed") return yield* end(access.reason);
      const about = (list) => bullets(list.map((name) => `\`${name}\`${repos[name].repository ? ` (${repos[name].repository})` : ""}`));

      // A worktree for each of `list` that has none, made together: each repository has its own checkout and claim.
      const worktrees = (list) => Effect.gen(function* () {
        const fresh = list.filter((name) => !places[name]);
        const made = yield* Effect.all(fresh.map((name) => step(
          `worktree-${name}`,
          { returns: S.Union([Place, S.Struct({ stop: S.String })]) },
          worktreeOf(repos[name].path, branch, repos[name].base, input.worktrees?.[name], { id: run.id, parent: parent?.run, workflow: EPIC, key: parent?.key, lender: parent?.lender, from: input.base }),
        )), { concurrency: FAN_OUT });
        for (const [i, name] of fresh.entries()) if (!made[i].stop) places[name] = made[i];
        const refused = made.find((place) => place.stop);
        if (refused) return yield* end(refused.stop);
      });
      Object.assign(ctx, { repos, names, about, worktrees });
      // The platform goes first: the architect may change what the repositories share, and they read it from this worktree.
      yield* worktrees([PLATFORM]);
      // From a `base`, a checkout shows another state than the epic's (a program's milestones are on its branch): every
      // repository gets its worktree first, for its scout, its neighbours and the stack.
      if (input.base) yield* worktrees(names);
      // The revisions the sessions read the other repositories at: their starting commits for the plan, then the laws of
      // the approved plan and the branches the loops build on.
      const refsAt = (name, refs) => step(name, { returns: S.Record(S.String, S.String) }, writeRefs(run.id, repos, refs));
      ctx.refs = yield* refsAt("refs-plan", Object.fromEntries(names.map((name) => [name, name === PLATFORM ? branch : repos[name].base])));
      const platform = asLeft(run.id, onBranch({ ...treeOf(ctx, PLATFORM), clean: true }, places[PLATFORM].base));
      const laws = yield* step.try("laws", { returns: S.String, retry: READ_RETRY, asks: true }, whileThere(platform, tryPromise(() =>
        checkPresets(places[PLATFORM].path, sessionsIn(settings, presetOf, { ...input, workflow: EPIC }), { refs: ctx.refs[PLATFORM] }))));
      if (laws.outcome === "failed") return yield* end(laws.reason);
      const readers = parent ? null : yield* step.try("readers", { returns: S.String, retry: READ_RETRY, asks: true },
        whileThere(platform, tryPromise(() => checkReaders(settings, { ...input, workflow: EPIC }, places[PLATFORM].path))));
      if (readers?.outcome === "failed") return yield* end(readers.reason);

      const planning = yield* planOf(ctx);
      if (planning.stop) return yield* end(planning.stop);
      yield* endIfClosed("open-plan");
      const { plan, head: planned } = planning;
      const working = plan.repos.map((r) => r.repo);
      Object.assign(ctx, { plan, planned, working });
      ctx.refs = yield* refsAt("refs-build", Object.fromEntries(names.map((name) =>
        [name, name === PLATFORM ? planned : working.includes(name) ? branch : repos[name].base])));
      // A criterion carries the number the architect gave it: the run gives it no other.
      const criteria = bullets(plan.criteria);
      // The plan on GitHub: a comment on the epic's issue, and under it an issue in each repository with a task, blocked
      // by the issues of the repositories that serve it. A relation that GitHub refuses does not hold the work back.
      // When the platform alone has a task, the epic's issue is that task's: the plan on it says all a sub-issue would.
      if (issue) {
        const alone = plan.repos.length === 1 && plan.repos[0].repo === PLATFORM;
        if (input.push !== false) yield* step.try("gh-status", { returns: S.String }, sign(input.project, issue, { status: "In progress" }));
        yield* step(
          "gh-plan",
          { returns: S.String },
          comment(run.id, input.project, issue, marker("epic", run.id, "plan"), `The plan of the epic \`${id}\`.\n\n${planning.outline}`, wanted(run.id)),
        );
        for (const r of alone ? [] : plan.repos) {
          tickets[r.repo] = yield* step(
            `gh-issue-${r.repo}`,
            { returns: S.String },
            subIssue(
              run.id,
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
      const neighbours = (repo) => neighboursOf(ctx, { repo, working });

      const { heads, wave, settle, reconcile } = loopsOf(ctx);

      const seams = yield* seamsOf(ctx, { heads, criteria, neighbours });
      if (seams.length > 0) log.push(`# The seams\n\n${builtSeams(seams)}`);

      const failed = yield* wave(
        "build",
        Object.fromEntries(
          plan.repos.map((r) => [
            r.repo,
            fill(prompts["repo-task"], {
              title: plan.title,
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
      const rows = (yield* settle("build", failed)) ? yield* reconcile("build") : null;
      if (!rows) return yield* end("the owner ended the run after the loops");
      const stray = rows.filter((q) => !q.answer);
      if (stray.length > 0)
        log.push(`# Requests left without an answer\n\n${bullets(stray.map((q) => `\`${q.from}\` to \`${q.to}\`: ${q.need} (${q.why})`))}`);

      const idle = working.flatMap((repo) => unseen(rows, repo));
      if (idle.length > 0)
        log.push(`# Answers not acted on\n\n${bullets(idle.map((q) => `\`${q.from}\` asked \`${q.to}\`: ${q.need}. Its answer, ${q.answer.status}: ${q.answer.note}`))}`);

      const open = working.filter((repo) => !loopPassed(last[repo].result));
      return yield* finishOf(ctx, ...verdictOf(open, rows));
    }),
);
