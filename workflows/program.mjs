// program: a goal too large for one go (an MVP, a PRD), built milestone by milestone. A run is one milestone. The
// architect plans it, an epic or a review loop builds it, and a stand checks it where it has something to use or a test
// to run. Then it is merged into the program's branches `program/<id>` or dropped on the owner's word. Then the run of
// the next one starts, unless the program ends there.
//
//   t3 workflow start program --key <unique> --input '{"project":"/abs/project","thread":"<id>","goal":"PRD.md"}'
//
// How it works and its input: docs/program.md.
import { exec } from "./src/engine/exec.mjs";
import { wanted } from "./src/engine/executions.mjs";
import { cancellation, forgetAddress, publicStep } from "./src/engine/links.mjs";
import { notify, pendingNotice } from "./src/engine/notices.mjs";
import { forPeople } from "./src/engine/secrets.mjs";
import { READ_RETRY, step, tryPromise } from "./src/engine/step.mjs";
import { bullets } from "./src/engine/text.mjs";
import { versions } from "./src/engine/versions.mjs";
import { comment } from "./src/github/comments.mjs";
import { marker } from "./src/github/gh.mjs";
import { abandon, endsWork, isClosed, sign, watchIssue } from "./src/github/issues.mjs";
import { cancelledPulls, forgetPulls, push } from "./src/github/pulls.mjs";
import { ASKS } from "./src/github/questions.mjs";
import { keepInput, recordRestart, remember } from "./src/github/saved-input.mjs";
import { planningOf } from "./src/planning/changes.mjs";
import { prdGoal } from "./src/program/completion.mjs";
import { architect } from "./src/program/architect.mjs";
import { buildOf } from "./src/program/build.mjs";
import { verifyGoal } from "./src/program/completion.mjs";
import { REOPEN, reporting } from "./src/program/github.mjs";
import { ownMark } from "./src/program/home.mjs";
import { cancelIssue, milestoneIssue, programIssue, programName } from "./src/program/issue.mjs";
import { Payload, ProgramInput, Setup } from "./src/program/keys.mjs";
import { closeAll, settle } from "./src/program/merge.mjs";
import { refsOf, setupOf } from "./src/program/places.mjs";
import { endStuck, Resume, resumeOf } from "./src/program/resume.mjs";
import { stopOnCancel, stopStands } from "./src/program/stack.mjs";
import { checkOf } from "./src/program/stand.mjs";
import { cancelHandoff, chainOf, stopUrl, successorKey } from "./src/program/stop.mjs";
import { checkGoalText, goalPath, ROADMAP } from "./src/project/goal.mjs";
import { hostOf } from "./src/project/host.mjs";
import { PLATFORM } from "./src/project/platform.mjs";
import { checkPresets, sessionsIn } from "./src/project/principles.mjs";
import { checkReaders } from "./src/project/reader.mjs";
import { asLeft, onBranch, release, whileThere } from "./src/runs/ownership.mjs";
import { invalidLimits } from "./src/runs/results.mjs";
import { finishWork, PROGRAM, startNext } from "./src/runs/runs.mjs";
import { begunFor, privateHandoff } from "./src/sessions/brief.mjs";
import { readPrompts } from "./src/sessions/prompts.mjs";
import { presetOf } from "./src/settings/roles.mjs";
import { forgetSettings, settingsOf } from "./src/settings/run.mjs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

const { workflow, stop, title, subject } = T3;
const S = Schema;

export default workflow(
  "program",
  {
    version: versions.program,
    payload: Payload,
    asks: ASKS,
    // The program records how to continue in T3 and on its issue. Each epic reports on its own issue.
    onEnd: (input, end) =>
      Effect.gen(function* () {
        const id = input.program ?? end.id.slice(0, 8);
        if (end.outcome === "cancelled") yield* cancelHandoff(id, yield* chainOf(id, input.chain, end.id), end.id);
        yield* finishWork(end, { children: true });
        if (end.outcome !== "cancelled") {
          forgetAddress(end.id);
          yield* forgetPulls(end.id);
          yield* stopStands(end.id); // a run can end in the middle of a check
          yield* release(end.id);
          return yield* forgetSettings(end.id);
        }
        // Its own stands: an `onEnd` that runs again finds none that stopped, and leaves the stand of a later run alone.
        const down = yield* stopOnCancel(end.id);
        const issue = yield* cancelIssue(input, id, end.id);
        const pulls = yield* cancelledPulls(input.project, end.id);
        const text = (private_) =>
          `## The program's run \`${end.id}\` was cancelled\n\n${cancellation(end, private_)}\n\n` +
          "The run it waited for, if any, is cancelled with it. " +
          (down ? (down.stopped ? "The stand it brought up is stopped. " : `⚠️ What it brought up is not stopped: ${private_ ? down.said : "Check cleanup in T3."}\n\n`) : "") +
          `Cancellation leaves earlier merges in place. A new run given \`"program": "${id}"\` ` +
          (issue ? "finishes any pending close and " : "") + "plans the next unsettled milestone with the work begun." + pulls;
        if (input.thread) yield* pendingNotice("cancelled", input.thread, end.id, text(true));
        if (issue) yield* comment(end.id, input.project, issue, marker("program", id, "cancelled", end.id), text(false));
        yield* forgetPulls(end.id);
        yield* forgetSettings(end.id);
        forgetAddress(end.id); // last: the texts above link to it
      }),
  },
  (request, run) =>
    Effect.gen(function* () {
      const input = { ...request };
      const settings = yield* settingsOf(input, run);
      const { identity } = settings.commands;
      const invalid = invalidLimits(input) ?? (input.goal.trim() ? undefined : "The program has no goal: give a text, or the file of the repository that holds it, as `goal`");
      if (invalid) return yield* stop(invalid);
      const id = input.program ?? run.id.slice(0, 8);
      const chain = input.chain?.first ?? run.id;
      if (input.chain) {
        const refused = yield* step("handoff", { returns: S.NullOr(S.String) }, Effect.gen(function* () {
          const { milestone } = input.chain;
          if ((yield* chainOf(id, input.chain, run.id)) !== chain) return `No run of the program ${id} handed milestone ${milestone} to this one. Start it without \`chain\``;
          const asked = yield* stopUrl(chain);
          return asked && `The owner stopped the program before milestone ${milestone}. ${asked}`;
        }));
        if (refused) return yield* stop(refused);
      }
      const refuse = (issue, reason, notice) => Effect.gen(function* () {
        if (issue) yield* step.try("gh-refused", { returns: S.String },
          comment(run.id, input.project, issue, marker("program", id, "refused", run.id), `## The program cannot go on\n\n${notice}`));
        yield* notify("notify", input.thread, run.id, `The program ${id} cannot go on: ${reason}`);
        return yield* stop(reason);
      });
      // This machine or GitHub can lack something, and the next run needs the input all the same.
      if (input.issue && !input.chain) yield* keepInput("keep-request", { workflow: PROGRAM, id, run: run.id, issue: input.issue }, ProgramInput, input);
      const host = yield* step.try("host", { returns: S.String }, Effect.tap(hostOf([input.project], { github: true, pushes: true, run: run.id, identity }),
        () => input.program ? Effect.void : tryPromise(() => checkGoalText(input.project, input.goal, input.base))));
      if (host.outcome === "failed") return yield* refuse(input.issue, host.reason, publicStep(run.id, "host", "This machine lacks something the program needs"));
      const left = input.milestones ?? 10;
      const branch = `program/${id}`;
      const name = yield* programName(input, id);
      if (!input.program && name?.file) input.goal = name.file;
      else if (isAbsolute(input.goal.trim())) input.goal = goalPath(input.project, input.goal) ?? input.goal;
      const source = { start: name?.start, goal: input.goal, identity };
      if (input.thread) yield* subject({ threadId: input.thread });
      const read = yield* programIssue(input, id, name?.headline ?? "Program", run.id, settings);
      const issue = read.url;
      // Whoever closes the issue ends the program. The run looks before each part of the work.
      const closing = `Somebody closed ${issue}, which ends the program.`;
      const closed = (name) => isClosed(name, run.id);
      watchIssue(run.id, input.project, issue);
      if (yield* closed("open")) return yield* refuse(issue, closing, REOPEN);
      const going = input.program && !input.chain;
      // Recovery can stop before the owner's new settings reach the issue.
      if (going) yield* recordRestart(run.id, input.project, issue, id, run.id);
      const headline = name?.headline ?? read.title;
      const named = read.title;
      const own = read.mark === ownMark(id);
      if (own) yield* step.try("gh-type", { returns: S.String }, sign(input.project, issue, { type: "Epic" }));
      // What going on ends is a step of its own: what it ended stays told when a later step fails.
      const stuck = going ? yield* step.try("resume-ended", { returns: S.Array(S.String), asks: true }, endStuck(id, run.id, issue)) : null;
      const ended = stuck?.outcome === "done" ? stuck.value : [];
      let recovery = stuck?.outcome === "failed" ? "resume-ended" : "resume";
      const resume = () => step.try(recovery, { returns: Resume, asks: true },
        resumeOf(id, branch, input.project, input.base, issue, ended, run.id, source));
      // Every run of a program that is under way reads from GitHub where it stands, the run of the next milestone too.
      let resumed = stuck?.outcome === "failed" ? stuck : input.program ? yield* resume() : null;
      if (resumed?.value?.closing) {
        const { closing, confirmed, repos } = resumed.value;
        const paths = { [PLATFORM]: input.project, ...repos };
        yield* closeAll(run.id, input.project, branch, {
          ...closing, confirmed, repos: closing.repos.map((r) => ({ ...r, path: paths[r.repo] })),
        }, true, "gh-resume-close");
        // GitHub, including its closing record, decides what the next run takes over.
        recovery = "resume-closed";
        resumed = yield* resume();
      }
      // A read of GitHub that lags behind the close would have the milestone just settled planned again.
      if (resumed?.outcome === "done" && input.chain && resumed.value.milestone !== input.chain.milestone)
        resumed = { outcome: "failed", reason: `GitHub shows the program at milestone ${resumed.value.milestone}, and this run was started for milestone ${input.chain.milestone}. Check the milestone's issue, then go on with \`/t3 resume\`.` };
      if (resumed?.outcome === "failed") {
        // What it ended before it failed is told with the failure: no later run finds it.
        const reason = resumed.reason + (ended.length ? `\n\nThe run ended first:\n${bullets(ended)}` : "");
        return yield* refuse(issue, reason, publicStep(run.id, recovery, "Recovery failed"));
      }
      if (!input.chain) yield* remember({ workflow: PROGRAM, id, run: run.id, issue }, ProgramInput, input, settings);
      const n = resumed?.value.milestone ?? 1;
      const before = resumed?.value.before ?? null;
      const attempt = resumed?.value.attempt ?? 1;
      // The milestone's name in keys and markers: a milestone planned again has its own build and comments.
      const m = attempt > 1 ? `m${n}.${attempt}` : `m${n}`;
      // What going on ended is told on the program's issue: the owner learns of it there, not from a run that is gone.
      if (ended.length)
        yield* step.try(
          "gh-resumed",
          { returns: S.String },
          comment(
            run.id,
            input.project,
            issue,
            marker("program", id, m, "resumed"),
            `## The program goes on at milestone ${n}\n\nThe run ${run.id} ended what could not go on:\n\n${bullets(ended)}`,
          ),
        );
      yield* title(`${m} plan · ${headline}`);
      const prompts = yield* step(
        "prompts",
        { returns: S.Record(S.String, S.String), retry: READ_RETRY },
        readPrompts("program", ["milestone", "prd", "completion", "by-epic", "by-loop", "plan-review", "stand", "task", "qa", "e2e", "e2e-red", "stand-red"], settings.language),
      );
      const ctx = { input, run, settings, id, branch, headline, n, issue, own, named, goalFile: name?.file, setup: null };
      const { tell, status, unready, publish, land, end, endIfClosed, asking } = reporting(ctx);
      yield* status("gh-status", issue, "In progress");

      const placed = yield* step.try("setup", { returns: Setup, asks: true }, setupOf(input.project, branch, input.base, run.id, resumed?.value, issue, source));
      if (placed.outcome === "failed") return yield* end(placed.reason, undefined, publicStep(run.id, "setup", "Setup failed"));
      const setup = (ctx.setup = placed.value);
      // The owner can name another goal for a program that goes on. The root PRD.md goes once a program has reached it.
      const lacking = input.program && !input.chain && !prdGoal(input) && (yield* step.try("goal", { returns: S.Void, retry: READ_RETRY }, tryPromise(() => checkGoalText(input.project, input.goal, setup.heads[PLATFORM]))));
      if (lacking?.outcome === "failed") return yield* refuse(issue, lacking.reason, publicStep(run.id, "goal", `The branch \`${branch}\` has no file with that goal`));
      // An earlier run can have reached the goal, or ended while it delivered that. A merge from here on would take in the half of what this one plans and builds.
      if (input.program) yield* step("gh-drafts", { returns: S.Array(S.String) }, unready());
      const plans = setup.loop ? {} : yield* step("refs-plan", { returns: S.Record(S.String, S.String) }, refsOf(ctx));
      const refs = plans[PLATFORM] ?? null;
      // Every repository of the product, for the milestones that follow may give any of them a session.
      const homes = Effect.all(Object.entries(setup.places).map(([repo, worktree]) => asLeft(run.id, onBranch({ worktree, branch, clean: true, creator: branch }, setup.heads[repo]))));
      const laws = yield* step.try("laws", { returns: S.String, retry: READ_RETRY, asks: true }, whileThere(homes, tryPromise(async () => {
        const said = [];
        for (const [repo, place] of Object.entries(setup.places)) {
          const sessions = sessionsIn(settings, presetOf, { ...input, workflow: PROGRAM, member: repo !== PLATFORM, alone: setup.loop });
          said.push(`${repo}: ${await checkPresets(place, sessions, { refs: plans[repo] })}`);
        }
        return said.join("\n");
      })));
      if (laws.outcome === "failed") return yield* end(laws.reason, undefined, publicStep(run.id, "laws", "Engineering Principles refuses a session"));
      const readers = yield* step.try("readers", { returns: S.String, retry: READ_RETRY, asks: true },
        whileThere(homes, tryPromise(() => checkReaders(settings, { ...input, workflow: PROGRAM, alone: setup.loop }, setup.worktree))));
      if (readers.outcome === "failed") return yield* end(readers.reason, undefined, publicStep(run.id, "readers", "A reviewer could write"));
      // The milestone's issue says it is planned again, and the issues of the attempt before go.
      const again = resumed?.value.again ?? null;
      if (again)
        yield* step.try(
          "gh-again",
          { returns: S.Array(S.String) },
          abandon(
            run.id,
            input.project,
            again.ticket,
            marker("program", id, m, "again"),
            again.epic,
            `## Milestone ${n} is planned again\n\nIts attempt before did not end: ${again.how}.` +
              (ended.length ? `\n\nThe run ${run.id} of the program ended:\n\n${bullets(ended)}` : "") +
              `\n\nThe run ${run.id} plans milestone ${n} again, on this issue${setup.left ? ", to go on with the work begun" : ""}; the issues of the attempt before are closed.`,
          ),
        );
      const inherited = resumed?.value.deferred;
      // The run before tells of its milestone what GitHub does not hold: the whole summary and what its stand showed.
      const report = [
        input.chain?.report ?? resumed?.value.report,
        inherited && `## Outstanding stand checks from the last merged milestone\n\n${JSON.stringify(inherited)}`,
      ].filter(Boolean).join("\n\n") || null;
      const previous = !resumed?.value.builds ? report : report + (setup.left
        ? `\n\n${privateHandoff(begunFor(setup.left))}`
        : "\nNo work was found outside the program branches.");
      const where = ctx.where =
        `The program's work is on the branch ${branch} of every repository; the roadmap is ` +
        `${ROADMAP} in ${setup.worktree}. The program on GitHub: ${issue}`;

      const milestone = yield* architect({ ...ctx, refs, prompts, where, previous, again, publish, land, end, asking, endIfClosed, accept: (heads) => { ctx.accepted = heads; } });
      if (milestone.done) {
        yield* tell("notify", `the goal is reached, no further milestone. ${where}\n\n${milestone.note}${milestone.pulls}`);
        return { program: id, milestones: n - 1, branch, note: milestone.note };
      }

      yield* endIfClosed("open-plan", `Milestone ${n}, "${milestone.title}", is planned and not built.`);
      yield* title(`${m} ${milestone.title}`);
      const ticket = yield* step(
        `gh-milestone-${n}`,
        { returns: S.NullOr(S.String) },
        milestoneIssue(
          run.id,
          input.project,
          issue,
          marker("program", id, `m${n}`),
          `Milestone ${n}: ${milestone.title}`,
          `${milestone.task}\n\nMilestone ${n} of the program \`${id}\`, ${issue}.` +
            (before ? `\n\nThe milestone before it, ${before.issue}, was built in part and left out: ${before.rest}` : ""),
        ),
      );
      if (ticket === null)
        return yield* end(
          `milestone ${n}, "${milestone.title}", is planned and not built: each milestone is a sub-issue of the program's ` +
            `issue, which holds 100 already, and GitHub takes no more. A new program goes on from here, with \`"base": "${branch}"\` and the same goal. ${where}`,
        );
      yield* step.try(`gh-sign-${n}`, { returns: S.String }, sign(input.project, ticket, { type: "Feature", status: "In progress" }));
      // Whoever reads the milestone that was cut finds where the program went on.
      if (before)
        yield* step.try(
          `gh-after-${n}`,
          { returns: S.String },
          comment(run.id, input.project, before.issue, marker("program", id, m, "after"), `🧩 The milestone after this one: ${ticket}`),
        );
      // The architect's word to the owner (its answer to what they said, what the milestone is) and what it left out
      // for them to take on. It is put before them, and the program goes on without waiting. The roadmap holds where
      // the program stands and what is ahead: its branch is pushed for the link to it.
      const owed = milestone.decisions?.length
        ? `🙋 **Needs you**: left out of the plan, since the goal does not state them. Each is yours to take on; until ` +
          `then the program builds on what it assumes.\n\n${bullets(milestone.decisions)}`
        : "";
      // An empty note with nothing left to the owner is no word: nothing is posted.
      const plan = [milestone.note.trim() && `💬 ${milestone.note.trim()}`, owed].filter(Boolean).join("\n\n");
      if (plan) {
        const pushed = yield* step.try(`gh-push-plan-${n}`, { returns: S.Boolean, asks: endsWork }, Effect.andThen(unready(),
          Effect.flatMap(push(run.id, input.project, branch, setup.bases[PLATFORM], milestone.heads[PLATFORM]), (sent) => !sent ? Effect.succeed(false)
            : Effect.map(exec("git", ["cat-file", "-e", `${milestone.heads[PLATFORM]}:${ROADMAP}`], input.project), ({ code }) => !code))));
        yield* step.try(
          `gh-plan-${n}`,
          { returns: S.String, asks: endsWork },
          comment(
            run.id,
            input.project,
            issue,
            marker("program", id, m, "plan"),
            `## Milestone ${n} planned: ${milestone.title}\n\n${plan}\n\n` +
              `📎 The milestone: ${ticket}${pushed.outcome === "failed" ? ` · ${publicStep(run.id, `gh-push-plan-${n}`, "Roadmap unavailable")}` : pushed.value ? ` · the roadmap: ${issue.split("/issues/")[0]}/blob/${branch}/${ROADMAP}` : ""}\n\n` +
              `An answer is a comment here: the architect of the next milestone reads it and marks it with 👀.`,
            wanted(run.id),
          ),
        );
        yield* tell(
          "plan",
          `${plan}\n\nAn answer is a comment on ${issue}: the architect of the next milestone reads it there and marks it with 👀.`,
        );
      }
      const qa = { ...ctx, unready, endIfClosed, m, milestone, ticket, prompts, shows: [], heads: [] };
      const build = buildOf(qa);
      const first = yield* build("");
      yield* step("build-base", { returns: S.Void }, Effect.andThen(verifyGoal(ctx, milestone), planningOf(branch).delete));
      // Checked on its stand, then settled; checked again when the owner says so. What its stands showed, whole and in
      // a line each, is gathered in `shows` and `heads`.
      const { heads } = qa;
      let checked = { ...first, next: undefined };
      // `verdict` leads the owner's report, the whole milestone in a word: loops that passed are no "passed" of a
      // milestone its stand failed or could not check.
      let fell, outcome, said, verdict, settled;
      // A stand that judged the whole task of a milestone its epic built only in part: nothing built it again.
      const cut =
        ", while its epic built only part of the milestone and left the rest out: the milestone did not fit one epic, " +
        "so no epic built it again, and the workflow's plan of it, not the code, needs a look";
      for (let round = 0; ; round++) {
        checked = yield* checkOf(qa, checked.built, checked.stored, build, checked.next);
        yield* title(`${m} ${milestone.title}`);
        const { built, stored, failed, blocked } = checked;
        fell = stored?.disposition === "passed" && (failed || blocked !== null); // its build passed, its stand did not
        const passed = stored?.disposition === "passed" && !fell;
        verdict = passed ? "✅ **Done**" : blocked ? "⛔ **Not checked**" : "❌ **Not done**";
        said = stored
          ? `${stored.outcome}${failed ? "; its stand showed the task not done" + (stored.rest ? cut : "") : blocked ? `; ${blocked}` : ""}`
          : `its run ${built.runId} ${built.outcome} without an accepted result`;
        // The outcome of a loop that passed begins with that word, the one of an epic does not.
        const became = failed ? "not done" : blocked ? "not checked" : stored?.disposition;
        outcome = !stored || said.startsWith(`${became}: `) ? said : `${became}: ${said}`;
        settled = yield* settle({
          ...qa,
          epic: setup.loop ? null : built.runId,
          changes: checked.next.changes,
          where,
          stored,
          passed,
          fell,
          blocked,
          round,
          shown: checked.shown,
          deferred: checked.deferred,
          outcome,
          publish,
          status,
          asking,
          end,
        });
        if (settled.choice !== "again") break;
        checked.next.pinned = settled.pinned;
      }
      const { stored } = checked;
      const { choice } = settled;
      if (choice === "merge") ctx.accepted = Object.fromEntries(stored.repos.map(({ repo, head }) => [repo, head]));

      // For the owner, on the program's issue and in T3: what was done and what they owe, in short; the rest
      // is on the milestone's issue. A build that left no such head (a review loop, or an epic whose summary failed)
      // is shown by its summary.
      const pulls = choice === "merge" ? yield* publish(`m${n}`, { published: stored.repos }) : "";
      const short =
        [
          `${verdict}: ${said}; ${choice === "merge" ? `merged into \`${branch}\`${fell ? ", for the next milestone to repair and to have checked" : ""}` : `dropped by the owner${stored.repos.length ? `: its work stays on \`${stored.branch}\`` : ""}`}.` +
            `\n\n${stored.brief?.done ?? stored.summary ?? ""}`.trimEnd(),
          heads.length ? `🔎 **On its stand**\n\n${bullets(heads)}` : "",
          settled.missed.length ? `⚠️ **Comparison left out**\n\n${bullets(settled.missed)}` : "",
          stored.brief?.owner.length ? `🙋 **Needs you**\n\n${bullets(stored.brief.owner)}` : "",
          choice === "merge" && stored.rest ? `🧩 **Left for a later milestone**\n\n${stored.rest}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");
      const more = `\n\n📎 ${setup.loop ? "What" : "The plan, the whole summary and what"} its stand showed: ${ticket}`;
      // Fold the hint counts, tokens and context under the report. If counting fails, the report says so and goes out.
      const usage = `usage-${n}`;
      const tokens = yield* step.try(
        usage,
        { returns: S.String },
        Effect.flatMap(exec("node", [fileURLToPath(new URL("./bin/usage.mjs", import.meta.url)), run.id]), (r) =>
          r.code === 0 ? Effect.succeed(forPeople(r.stdout.trim())) : Effect.fail(new Error(`bin/usage.mjs: ${r.out.trim()}`)),
        ),
      );
      const spent = `\n\n${tokens.outcome === "done" ? tokens.value : `⚠️ ${publicStep(run.id, usage, "Usage count failed")}`}`;
      yield* step.try(
        `gh-report-${n}`,
        { returns: S.String },
        comment(run.id, input.project, issue, marker("program", id, m, "report"), `## Milestone ${n} ${choice === "merge" ? "merged" : "dropped"}: ${milestone.title}\n\n${short}${pulls}${more}${spent}`),
      );
      const finish = (reason) => end(
        `"${milestone.title}"\n\n${short}${more}\n\n${reason} ${where}`,
        choice === "merge" ? pulls : undefined,
        `${reason} Use \`/t3 resume\` on this issue to continue.`,
      );
      if (yield* closed("open-next")) return yield* finish(closing);
      if (left <= 1) return yield* finish(`The run's limit of milestones is reached. Start the program again with "program": "${id}" to go on.`);
      const next = yield* step(
        "next",
        { returns: S.NullOr(S.String) },
        Effect.flatMap(stopUrl(chain), (asked) =>
          asked
            ? Effect.succeed(null)
            : Effect.andThen(release(run.id), startNext(run.id, PROGRAM, successorKey(id, n + 1, chain), {
                ...input,
                program: id,
                milestones: left - 1,
                chain: { first: chain, milestone: n + 1, report: settled.report },
              })),
        ),
      );
      if (next === null) return yield* finish("The owner stopped the program after this milestone.");
      yield* tell("notify", `"${milestone.title}"\n\n${short}${pulls}${more}\n\nThe next milestone is the run ${next}. ${where}`);
      return { program: id, milestone: n, choice, next };
    }),
);
