// program: a goal too large for one go (an MVP, a PRD), built milestone by milestone. A run is one milestone: the
// architect plans it, an epic or a review loop builds it, a stand checks it where it has something to use or a test to
// run, and it is merged into the program's branches `program/<id>` or dropped on the owner's word. Then the run of the
// next one starts, unless the program ends there.
//
//   t3 workflow start program --key <unique> --input '{"root":"/abs/root","thread":"<id>","goal":"PRD.md"}'
//
// Its design and its input: program/README.md. What the workflows share: README.md.
import { begunFor, privateHandoff } from "./lib/brief.mjs";
import { versions } from "./lib/versions.mjs";
import { isAbsolute } from "node:path";
import { goalPath } from "./lib/project.mjs";
import { fileURLToPath } from "node:url";
import { markerLine } from "./lib/markers.mjs";
import { ASKS, cancelledPulls, forgetPulls, abandon, comment, marker, push, sign } from "./lib/github.mjs";
import { architect } from "./lib/program-architect.mjs";
import { planningOf } from "./lib/plan-changes.mjs";
import { verifyGoal } from "./lib/program-completion.mjs";
import { buildOf } from "./lib/program-build.mjs";
import { reporting } from "./lib/program-github.mjs";
import { cancelIssue, milestoneIssue, programIssue, programName } from "./lib/program-issue.mjs";
import { PROGRAM, Payload, Setup, tagOf } from "./lib/program-keys.mjs";
import { cancelHandoff, stopUrl, successorKey } from "./lib/program-stop.mjs";
import { closeAll, settle, showed } from "./lib/program-merge.mjs";
import { pairText } from "./lib/comparison.mjs";
import { checkOf } from "./lib/program-stand.mjs";
import { release } from "./lib/ownership.mjs";
import { setupOf } from "./lib/program-places.mjs";
import { stopOnCancel } from "./lib/program-stack.mjs";
import { Resume, endStuck, resumeOf } from "./lib/program-resume.mjs";
import { cancellation, finishWork, bullets, exec, invalidLimits, notify, publicStep, readPrompts, pendingNotice, startRun } from "./lib/shell.mjs";
import { recordRestart, remember } from "./lib/resume-input.mjs";
import { READ_RETRY, step } from "./lib/step.mjs";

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
        if (end.outcome === "cancelled") yield* cancelHandoff(id, input.chain ?? end.id, end.id);
        yield* finishWork(end, { children: true });
        if (end.outcome !== "cancelled") return yield* Effect.andThen(forgetPulls(end.id), release(end.id));
        // Its own stands: an `onEnd` that runs again finds none that stopped, and leaves the stand of a later run alone.
        const down = yield* stopOnCancel(end.id);
        const issue = yield* cancelIssue(input, id);
        const pulls = yield* cancelledPulls(input.root, end.id);
        const text = (private_) =>
          `## The program's run \`${end.id}\` was cancelled\n\n${cancellation(end, private_)}\n\n` +
          "The run it waited for, if any, is cancelled with it. " +
          (down ? (down.stopped ? "The stand it brought up is stopped. " : `⚠️ What it brought up is not stopped: ${private_ ? down.said : "Check cleanup in T3."}\n\n`) : "") +
          `Cancellation leaves earlier merges in place. A new run given \`"program": "${id}"\` ` +
          (issue ? "finishes any pending close and " : "") + "plans the next unsettled milestone with the work begun." + pulls;
        if (input.thread) yield* pendingNotice("cancelled", input.thread, end.id, text(true));
        if (issue) yield* comment(input.root, issue, marker("program", id, "cancelled", end.id), text(false));
        yield* forgetPulls(end.id);
      }),
  },
  (request, run) =>
    Effect.gen(function* () {
      const input = { ...request };
      const invalid = invalidLimits({ ...input.epic, milestones: input.milestones });
      if (invalid) return yield* stop(invalid);
      const id = input.program ?? run.id.slice(0, 8);
      const chain = input.chain ?? run.id;
      if (input.chain) {
        const asked = yield* step("handoff", { returns: S.NullOr(S.String) }, stopUrl(chain));
        if (asked) return yield* stop(`The owner stopped the program before milestone ${input.milestone}. ${asked}`);
      }
      const left = input.milestones ?? 10;
      const branch = `program/${id}`;
      const name = yield* programName(input, id);
      if (!input.program && name?.file) input.goal = name.file;
      else if (isAbsolute(input.goal.trim())) input.goal = goalPath(input.root, input.goal) ?? input.goal;
      const source = { initialRoot: name?.initialRoot, goal: input.goal };
      if (input.thread) yield* subject({ threadId: input.thread });
      yield* T3.tags([tagOf(id)]);
      const read = yield* programIssue(input, id, name?.headline ?? "Program", run.id);
      const issue = read?.url ?? null;
      const going = input.program && input.milestone === undefined;
      // Recovery can stop before the owner's new settings reach the issue.
      if (going && issue) yield* recordRestart(input.root, issue, id, run.id);
      const headline = name?.headline ?? read?.title ?? "Program";
      const named = read?.title ?? headline;
      const own = issue !== null && read.viewerDidAuthor && markerLine(read.body) === marker("program", id);
      if (own) yield* step.try("gh-type", { returns: S.String }, sign(input.root, issue, { type: "Epic" }));
      // What going on ends is a step of its own: what it ended stays told when a later step fails.
      const stuck = going ? yield* step.try("resume-ended", { returns: S.Array(S.String) }, endStuck(id, run.id)) : null;
      const ended = stuck?.outcome === "done" ? stuck.value : [];
      let recovery = stuck?.outcome === "failed" ? "resume-ended" : "resume";
      const resume = () => step.try(recovery, { returns: Resume },
        resumeOf(id, branch, input.root, input.base, issue, ended, run.id, source));
      let resumed = stuck?.outcome === "failed" ? stuck : going ? yield* resume() : null;
      if (resumed?.value?.closing) {
        const { closing, confirmed, repos } = resumed.value;
        const paths = { root: input.root, ...repos };
        yield* closeAll(input.root, branch, {
          ...closing, confirmed, repos: closing.repos.map((r) => ({ ...r, path: paths[r.repo] })),
        }, true, "gh-resume-close");
        // GitHub, including its closing record, decides what the next run takes over.
        recovery = "resume-closed";
        resumed = yield* resume();
      }
      if (resumed?.outcome === "failed") {
        // What it ended before it failed is told with the failure: no later run finds it.
        const reason = resumed.reason + (ended.length ? `\n\nThe run ended first:\n${bullets(ended)}` : "");
        if (issue)
          yield* step.try(
            "gh-refused",
            { returns: S.String },
            comment(input.root, issue, marker("program", id, "refused", run.id), `## The program cannot go on\n\n${publicStep(run.id, recovery, "Recovery failed")}`),
          );
        yield* notify("notify", input.thread, run.id, `The program ${id} cannot go on: ${reason}`);
        return yield* stop(reason);
      }
      if (issue && input.milestone === undefined) yield* remember(PROGRAM, id, run.id, issue, input);
      const n = input.milestone ?? resumed?.value.milestone ?? 1;
      const before = input.before ?? resumed?.value.before ?? null;
      const attempt = resumed?.value.attempt ?? 1;
      // The milestone's name in keys and markers: a milestone planned again has its own build and comments.
      const m = attempt > 1 ? `m${n}.${attempt}` : `m${n}`;
      // What going on ended is told on the program's issue: the owner learns of it there, not from a run that is gone.
      if (issue && ended.length)
        yield* step.try(
          "gh-resumed",
          { returns: S.String },
          comment(
            input.root,
            issue,
            marker("program", id, m, "resumed"),
            `## The program goes on at milestone ${n}\n\nThe run ${run.id} ended what could not go on:\n\n${bullets(ended)}`,
          ),
        );
      yield* title(`${m} plan · ${headline}`);
      const prompts = yield* step(
        "prompts",
        { returns: S.Record(S.String, S.String), retry: READ_RETRY },
        readPrompts(new URL("./program/", import.meta.url), ["milestone", "prd", "completion", "by-epic", "by-loop", "plan-review", "task", "qa", "e2e", "e2e-red", "stand-red"]),
      );
      const ctx = { input, run, id, branch, headline, n, issue, own, named, setup: null };
      const { tell, status, publish, land, end, asking } = reporting(ctx);
      yield* status("gh-status", issue, "In progress");

      const placed = yield* step.try("setup", { returns: Setup }, setupOf(input.root, branch, input.base, run.id, resumed?.value, issue, source));
      if (placed.outcome === "failed") return yield* end(placed.reason, undefined, publicStep(run.id, "setup", "Setup failed"));
      const setup = (ctx.setup = placed.value);
      // The milestone's issue says it is planned again, and the issues of the attempt before go.
      const again = resumed?.value.again ?? null;
      if (again)
        yield* step.try(
          "gh-again",
          { returns: S.Array(S.String) },
          abandon(
            input.root,
            again.ticket,
            marker("program", id, m, "again"),
            again.epic,
            `## Milestone ${n} is planned again\n\nIts attempt before did not end: ${again.how}.` +
              (ended.length ? `\n\nThe run ${run.id} of the program ended:\n\n${bullets(ended)}` : "") +
              `\n\nThe run ${run.id} plans milestone ${n} again, on this issue${setup.left ? ", to go on with the work begun" : ""}; the issues of the attempt before are closed.`,
          ),
        );
      const inherited = input.deferred ?? resumed?.value.deferred;
      const report = [
        input.report ?? resumed?.value.report,
        inherited && `## Outstanding stand checks from the last merged milestone\n\n${JSON.stringify(inherited)}`,
      ].filter(Boolean).join("\n\n") || null;
      const previous = !resumed?.value.builds ? report : report + (setup.left
        ? `\n\n${privateHandoff(begunFor(setup.left))}`
        : "\nNo work was found outside the program branches.");
      const where =
        `The program's work is on the branch ${branch} of the root and of every repository; the roadmap is ` +
        `${setup.roadmap} in ${setup.worktree}.` +
        (issue ? ` The program on GitHub: ${issue}` : ` The program keeps its history in T3.`);

      const milestone = yield* architect({ input, run, n, headline, branch, issue, setup, prompts, where, previous, again, publish, land, end, asking });
      if (milestone.done) {
        yield* tell("notify", `the goal is reached, no further milestone. ${where}\n\n${milestone.note}${milestone.pulls}`);
        return { program: id, milestones: n - 1, branch, note: milestone.note };
      }

      yield* title(`${m} ${milestone.title}`);
      const ticket = issue
        ? yield* step(
            `gh-milestone-${n}`,
            { returns: S.NullOr(S.String) },
            milestoneIssue(
              input.root,
              issue,
              marker("program", id, `m${n}`),
              `Milestone ${n}: ${milestone.title}`,
              `${milestone.task}\n\nMilestone ${n} of the program \`${id}\`, ${issue}.` +
                (before ? `\n\nThe milestone before it, ${before.issue}, was built in part and left out: ${before.rest}` : ""),
            ),
          )
        : null;
      if (issue && ticket === null)
        return yield* end(
          `milestone ${n}, "${milestone.title}", is planned and not built: each milestone is a sub-issue of the program's ` +
            `issue, which holds 100 already, and GitHub takes no more. A new program goes on from here, with \`"base": "${branch}"\` and the same goal. ${where}`,
        );
      if (ticket) {
        yield* step.try(`gh-sign-${n}`, { returns: S.String }, sign(input.root, ticket, { type: "Feature", status: "In progress" }));
        // Whoever reads the milestone that was cut finds where the program went on.
        if (before)
          yield* step.try(
            `gh-after-${n}`,
            { returns: S.String },
            comment(input.root, before.issue, marker("program", id, m, "after"), `🧩 The milestone after this one: ${ticket}`),
          );
      }
      // The architect's word to the owner (its answer to what they said, what the milestone is) and what it left out
      // for them to take on: put before them, and the program goes on without waiting. The roadmap holds where the
      // program stands and what is ahead: the root's branch is pushed for the link to it.
      const owed = milestone.decisions?.length
        ? `🙋 **Needs you**: left out of the plan, since the goal does not state them. Each is yours to take on; until ` +
          `then the program builds on what it assumes.\n\n${bullets(milestone.decisions)}`
        : "";
      // An empty note with nothing left to the owner is no word: nothing is posted.
      const plan = [milestone.note.trim() && `💬 ${milestone.note.trim()}`, owed].filter(Boolean).join("\n\n");
      if (plan) {
        if (issue) {
          yield* step.try(`gh-push-plan-${n}`, { returns: S.Boolean }, push(input.root, branch, setup.bases.root, milestone.heads.root));
          yield* step.try(
            `gh-plan-${n}`,
            { returns: S.String },
            comment(
              input.root,
              issue,
              marker("program", id, m, "plan"),
              `## Milestone ${n} planned: ${milestone.title}\n\n${plan}\n\n` +
                `📎 The milestone: ${ticket} · the roadmap: ${issue.split("/issues/")[0]}/blob/${branch}/${setup.roadmap}\n\n` +
                `An answer is a comment here: the architect of the next milestone reads it and marks it with 👀.`,
            ),
          );
        }
        yield* tell(
          "plan",
          `${plan}\n\n` +
            (issue
              ? `An answer is a comment on ${issue}: the architect of the next milestone reads it there and marks it with 👀.`
              : `The program is not on GitHub: an answer is a line in ${setup.roadmap} on ${branch}, where the architect of the next milestone reads it.`),
        );
      }
      const qa = { ...ctx, m, milestone, ticket, prompts, shows: [], heads: [] };
      const build = buildOf(qa);
      const first = yield* build("");
      yield* step("build-base", { returns: S.Void }, Effect.andThen(verifyGoal(ctx, milestone), planningOf(branch).delete));
      // Checked on its stand, then settled; checked again when the owner says so. What its stands showed, whole and in
      // a line each, is gathered in `shows` and `heads`.
      const { shows, heads } = qa;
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
        outcome = stored ? `${failed ? "not done: " : blocked ? "not checked: " : `${stored.disposition}: `}${said}` : said;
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
          inherited,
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
      const seen = shows.join("\n\n");
      const { choice } = settled;

      // For the owner, on the program's issue and in T3: what was done and what they owe, in short; the rest
      // is on the milestone's issue. A build that left no such head (a review loop, or an epic whose summary failed)
      // is shown by its summary.
      const pulls = choice === "merge" ? yield* publish(`m${n}`, { published: stored.repos }) : "";
      const short =
        [
          `${verdict}: ${said}; ${choice === "merge" ? `merged into \`${branch}\`${fell ? ", for the next milestone to repair and to have checked" : ""}` : `dropped by the owner: its work stays on \`${stored.branch}\``}.` +
            `\n\n${stored.brief?.done ?? stored.summary ?? ""}`.trimEnd(),
          heads.length ? `🔎 **On its stand**\n\n${bullets(heads)}` : "",
          ...(!issue && choice === "merge" ? stored.repos.filter((r) => r.comparison).map((r) => pairText(r.comparison)) : []),
          settled.missed.length ? `⚠️ **Comparison left out**\n\n${bullets(settled.missed)}` : "",
          stored.brief?.owner.length ? `🙋 **Needs you**\n\n${bullets(stored.brief.owner)}` : "",
          choice === "merge" && stored.rest ? `🧩 **Left for a later milestone**\n\n${stored.rest}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");
      const more = ticket ? `\n\n📎 ${setup.loop ? "What" : "The plan, the whole summary and what"} its stand showed: ${ticket}` : fell ? showed(seen) : "";
      // Fold the hint counts, tokens and context under the report. If counting fails, the report still goes out.
      if (issue) {
        const tokens = yield* step.try(
          `usage-${n}`,
          { returns: S.String },
          Effect.flatMap(exec("node", [fileURLToPath(new URL("./lib/usage.mjs", import.meta.url)), run.id]), (r) =>
            r.code === 0 ? Effect.succeed(r.stdout.trim()) : Effect.fail(new Error(`lib/usage.mjs: ${r.out.trim()}`)),
          ),
        );
        const spent = tokens.outcome === "done" ? `\n\n${tokens.value}` : "";
        yield* step.try(
          `gh-report-${n}`,
          { returns: S.String },
          comment(input.root, issue, marker("program", id, m, "report"), `## Milestone ${n} ${choice === "merge" ? "merged" : "dropped"}: ${milestone.title}\n\n${short}${pulls}${more}${spent}`),
        );
      }
      const finish = (reason) => end(
        `"${milestone.title}"\n\n${short}${more}\n\n${reason} ${where}`,
        choice === "merge" ? pulls : undefined,
        `${reason} Use \`/t3 resume\` on this issue to continue.`,
      );
      if (left <= 1) return yield* finish(`The run's limit of milestones is reached. Start the program again with "program": "${id}" to go on.`);
      const next = yield* step(
        "next",
        { returns: S.NullOr(S.String) },
        Effect.flatMap(stopUrl(chain), (asked) =>
          asked
            ? Effect.succeed(null)
            : Effect.andThen(release(run.id), startRun(PROGRAM, successorKey(id, n + 1, chain), {
                ...input,
                chain,
                program: id,
                milestone: n + 1,
                milestones: left - 1,
                report: settled.report,
                before: settled.before,
                deferred: settled.deferred,
              })),
        ),
      );
      if (next === null) return yield* finish("The owner stopped the program after this milestone.");
      yield* tell("notify", `"${milestone.title}"\n\n${short}${pulls}${more}\n\nThe next milestone is the run ${next}. ${where}`);
      return { program: id, milestone: n, choice, next };
    }),
);
