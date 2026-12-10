// program: a goal too large for one epic (an MVP, a PRD), built milestone by milestone.
//
//   architect picks the next milestone -> epic -> its stand: end-to-end tests, QA, and a new epic while it fails
//   -> merge into the program's branches -> the next run, and again
//
// - Nothing is planned whole in advance. A run is one milestone: the architect reads the goal, the roadmap and how the
//   milestone before ended, brings the roadmap up to date and details only the next milestone, sized to one epic: a
//   part that works end to end. The first one is the skeleton: every repository running
//   together on the thinnest path through the system.
// - The roadmap is a file of the root repository (`roadmap` of epic.json, default docs/roadmap.md), committed by the
//   architect: the memory between milestones is git, and every architect is a new session that reads it.
// - The milestone is built by a run of `epic` (epic.mjs), which starts from the program's branch `program/<id>` in
//   every repository. A milestone that is merged moves those branches forward to it; `main` is never touched, and the
//   owner merges the program's branches when they choose.
// - Every repository has one worktree of the program, and each milestone's epic builds in it on its own branch: the
//   milestones follow one another, so one folder per repository holds their builds, and a milestone starts on the
//   build cache of the one before.
// - A milestone is no release: what an earlier one wrote binds no later one. An obligation the goal does not state is
//   the owner's to take on: the architect leaves it out and names it (`decisions`), the run puts it before the owner
//   with the architect's `note` and goes on, and what the owner writes on the program's issue reaches the architect
//   of the next milestone, which marks it with 👀 and answers in its `note`. It takes each word for what it is: a
//   decision goes to the root's record of them, a direction to the program is carried out and at most kept in the
//   roadmap until it ends, and one to stop ends the program (`stop` of the architect).
// - When the architect gave the milestone something new for a user to see or do on the running system (`qa`) or named end-to-end tests
//   the owner asked for (`e2e`), and its epic passed, the milestone's stand comes up from the program's worktrees by
//   the root's `stack-up`. Before that its builds are asked for (`stack-build`), and a loop of the root writes the
//   tests the architect gave to write. On the stand the tests named run (`stack-e2e`), and QA uses what the
//   milestone built, once, through the door its user goes through (a page, a command, a call), and says whether it
//   is what the task asks. What the stand showed goes on the milestone's issue; all its scripts printed stays in
//   files on the server, which the sessions and the owner are pointed to. A start of the stand that fails goes to a
//   loop of the root that repairs its cause, test first, and the stand starts again. Where it fails, a new epic builds the milestone again from the branch the one before
//   ended on, told the task, what was built and what the stand showed, and the stand is checked again: twice at most
//   (lib/program-stand.mjs). A milestone its stand still fails did not pass. Neither does one whose epic built only
//   part of it (`rest`) and whose stand fails: it did not fit one epic, and the owner is asked at once. A stand that could not be checked (a
//   stack script exited 75, for what no code of the repositories gives; QA could not look) builds nothing again: the
//   owner is asked at once, and may have the same work checked again. The acceptance tests stay the gate of the
//   loops: no epic writes or runs an end-to-end test.
// - The owner is not asked to look at work midway. A milestone that passed is merged unasked, unless the owner asked
//   to see the milestones (`autoMerge: false`) and this one gives them something to see or try (`review` of the
//   architect). A milestone that did not pass always goes to the owner: merge it as it is, drop it, or stop. While
//   they decide, the same stand stays up for them to try, with what it showed and where the work is.
// - The run then starts the run of the next milestone and ends: one run per milestone keeps each journal short.
// - A run given `program` without `milestone` (the owner going on after the limit of milestones, a stop, a cancel or a
//   restart of the T3 server) goes on where the program stands (`resumeOf`): after the last milestone that was merged
//   or dropped, or with the one that was not, planned again under its number and on its issue, its epic going on with
//   the work begun (lib/program-left.mjs), the owner's commits on it included. A run that cannot go on (T3 restarted
//   without its version) is ended there, and what its end leaves undone is done and told.
// - A cancelled run leaves no work behind it: the run it waits for (its epic, the loop of its end-to-end tests) is
//   cancelled, a stand it brought up is stopped, and its issue says so (`onEnd`).
// - The program shows on GitHub (lib/github.mjs), on `issue`, the program's issue in the root repository, or on one it
//   opens there itself when given none (`ownIssue`). A milestone is a sub-issue of it, and its epic hangs the
//   repositories' issues under the milestone. That epic opens no pull request, since its work lands in the program's
//   branches: a milestone that is merged or dropped is a comment on the program's issue, and a merged one pushes the
//   branches, keeps a pull request per repository from `program/<id>` (a draft until the goal is reached) and closes
//   its issues; each pull request names with "Closes" the issues of its repository that the merged milestones
//   closed, so GitHub links them. A question to the owner names the issue, the pull requests and the milestone's diff on GitHub.
// - The program's issue is the owner's page: per milestone it gets what the architect says and asks, then what was
//   done and what the owner owes, each in a few lines; the plan, the summary and what the stand showed stay on the
//   milestone's issue. It is "In progress" until the architect holds the goal reached, whatever its sub-issues
//   show: a milestone may be cut (`rest` of its epic), and the next one is opened only when it is planned. Nothing
//   closes it but the owner, or their merge of the one pull request of a program that opened the issue itself.
// - A session that dies twice (lib/persist.mjs) is told on the program's issue and to `thread`; the epic of a
//   milestone gets `thread` as its `watcher`, and passes it on to its loops.
//
// The prompt is in program/, read at the start of each run; program/README.md and epic/README.md describe the design.
//
//   t3 workflow start program --key <unique> --input '{"root":"/abs/root","thread":"<id>","goal":"PRD.md"}'
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Issue, abandon, comment, foundIssue, gh, madeBy, marker, ownIssue, push, readIssue, sign, subIssue } from "./lib/github.mjs";
import { child } from "./lib/persist.mjs";
import { architect } from "./lib/program-architect.mjs";
import { reporting } from "./lib/program-github.mjs";
import { EPIC, EpicResult, PROGRAM, Payload, Setup } from "./lib/program-keys.mjs";
import { settle } from "./lib/program-merge.mjs";
import { checkOf } from "./lib/program-stand.mjs";
import { setupOf } from "./lib/program-places.mjs";
import { Resume, endStuck, epicOf, leftOut, resumeOf, tagOf } from "./lib/program-resume.mjs";
import { exec, onStand, readPrompts, resultOf, standOf, startRun } from "./lib/shell.mjs";

const { workflow, step, stop, title, subject } = T3;
const S = Schema;

// The line a program is named by: the first heading of the file its goal names, else the goal's first line.
const headlineOf = (root, goal) =>
  Effect.promise(async () => {
    const text = goal.trim().includes("\n") ? null : await readFile(join(root, goal.trim()), "utf8").catch(() => null);
    return (/^#\s+(.+)$/m.exec(text ?? "")?.[1] ?? goal.trim().split("\n")[0]).trim().slice(0, 60);
  });

export default workflow(
  "program",
  {
    version: 24,
    payload: Payload,
    asks: { owner: "Question of a program" },
    // A cancelled run cleans up after itself: the run it waits for (the milestone's epic, the loop of its end-to-end
    // tests) is a run of its own, which T3 does not cancel with the program; the stand it brought up goes down; and
    // the program's issue says what happened and how to go on. The epic tells its own issue.
    onEnd: (input, end) =>
      Effect.gen(function* () {
        if (end.outcome !== "cancelled") return;
        const id = input.program ?? end.id.slice(0, 8);
        // Only the run this one started: an `onEnd` that runs again later must not end the epic of a run that went on.
        const epic = Option.getOrNull(yield* epicOf(end.id).get);
        if (epic) yield* T3.cancel(epic, `the program run ${end.id} was cancelled`);
        // The stand once: an `onEnd` that runs again finds it gone, and leaves the stand of a later run alone.
        const stand = Option.getOrNull(yield* standOf(end.id).get);
        const down = stand?.down ? yield* onStand(stand, stand.down) : null;
        if (stand) yield* standOf(end.id).delete;
        // As in the body: a root where the issue cannot be looked for (one not on GitHub) has none to tell.
        const issue = input.issue ?? (yield* Effect.orElseSucceed(foundIssue(input.root, marker("program", id)), () => null))?.url;
        if (issue)
          yield* comment(
            input.root,
            issue,
            marker("program", id, "cancelled", end.id),
            `## The program's run \`${end.id}\` was cancelled\n\n${end.reason ?? "No reason was given."}\n\n` +
              (epic ? `The run ${epic} it waited for is cancelled with it; its issue says what it leaves. ` : "") +
              (down ? (down.code === 0 ? "The stand it brought up is stopped. " : `The stand it brought up did not stop (\`${stand.down}\` exited ${down.code}):\n\n${down.out.slice(-2000)}\n\n`) : "") +
              `Nothing is merged that was not merged before. A new run given \`"program": "${id}"\` goes on: it plans the milestone that did not end again, on its issue, and goes on with the work begun.`,
          );
      }),
  },
  (input, run) =>
    Effect.gen(function* () {
      const id = input.program ?? run.id.slice(0, 8);
      const left = input.milestones ?? 10;
      const branch = `program/${id}`;
      const headline = yield* step("headline", { returns: S.String }, headlineOf(input.root, input.goal));
      if (input.thread) yield* subject({ threadId: input.thread });
      yield* T3.tags([tagOf(id)]);
      // A program given no issue opens its own; one that cannot be opened (a root not on GitHub) holds nothing back.
      const read = yield* step.try(
        "issue",
        { returns: Issue },
        input.issue
          ? readIssue(input.root, input.issue)
          : ownIssue(
              input.root,
              marker("program", id),
              headline,
              `The goal: ${input.goal}\n\nBuilt milestone by milestone by the T3 workflow \`program\` on the branch \`${branch}\` of the root and of every repository. Each milestone is a sub-issue and a comment here; the pull requests from \`${branch}\` stay drafts until the goal is reached, and merging them is the owner's.`,
            ),
      );
      const issue = read.outcome === "done" ? read.value.url : null;
      // An issue the program opened itself carries its marker: it is named as the program is and typed as an epic,
      // also one opened under another name. An issue the owner gave keeps its title and type.
      const own = issue !== null && read.value.body.includes(marker("program", id));
      const named = own ? headline : (read.value?.title ?? headline);
      if (own) {
        if (read.value.title !== headline) yield* step.try("gh-title", { returns: S.String }, gh(input.root, "issue", "edit", issue, "--title", headline));
        yield* step.try("gh-type", { returns: S.String }, sign(input.root, issue, { type: "Epic" }));
      }
      const going = input.program && input.milestone === undefined;
      // What going on ends is a step of its own: what it ended stays told when a later step fails.
      const stuck = going ? yield* step.try("resume-ended", { returns: S.Array(S.String) }, endStuck(id, run.id)) : null;
      const resumed =
        stuck?.outcome === "failed"
          ? stuck
          : going
            ? yield* step.try("resume", { returns: Resume }, resumeOf(id, branch, input.root, input.base, issue, stuck.value))
            : null;
      const ended = stuck?.outcome === "done" ? stuck.value : [];
      if (resumed?.outcome === "failed") {
        // What it ended before it failed is told with the failure: no later run finds it.
        const reason = resumed.reason + (ended.length ? `\n\nThe run ended first:\n${ended.map((e) => `- ${e}`).join("\n")}` : "");
        if (issue)
          yield* step.try(
            "gh-refused",
            { returns: S.String },
            comment(input.root, issue, marker("program", id, "refused", run.id), `## The program cannot go on\n\nThe run ${run.id}: ${reason}`),
          );
        if (input.thread)
          yield* step(
            "notify",
            { returns: S.Number },
            Effect.map(exec("t3", ["thread", "send", input.thread, `The program ${id} cannot go on: ${reason}`]), (r) => r.code),
          );
        return yield* stop(reason);
      }
      const n = input.milestone ?? resumed?.value.milestone ?? 1;
      const previous = input.report ?? resumed?.value.report ?? null;
      const before = input.before ?? resumed?.value.before ?? null;
      const attempt = resumed?.value.attempt ?? 1;
      // The milestone's name in keys and markers: a milestone planned again has its own epic and comments.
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
            `## The program goes on: milestone ${n} is planned again\n\nThe run ${run.id} ended what could not go on:\n\n` +
              `${ended.map((e) => `- ${e}`).join("\n")}\n\nNothing of it is merged. Milestone ${n} is planned again, on its issue.`,
          ),
        );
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
            madeBy("epic", again.epic),
            `## Milestone ${n} is planned again\n\nIts attempt before did not end: ${again.how}.` +
              (ended.length ? `\n\nThe run ${run.id} of the program ended:\n\n${ended.map((e) => `- ${e}`).join("\n")}` : "") +
              `\n\nThe run ${run.id} plans milestone ${n} again, on this issue${resumed.value.left ? ", to go on with the work begun" : ""}; the issues of the attempt before are closed.`,
          ),
        );
      yield* title(`${m} plan · ${headline}`);
      const prompts = yield* step(
        "prompts",
        { returns: S.Record(S.String, S.String) },
        readPrompts(new URL("./program/", import.meta.url), ["milestone", "qa", "e2e", "e2e-red", "stand-red"]),
      );
      const ctx = { input, run, id, branch, headline, n, issue, own, named, setup: null };
      const { tell, status, publish, land, end, asking } = reporting(ctx);
      yield* status("gh-status", issue, "In progress");

      const placed = yield* step.try("setup", { returns: Setup }, setupOf(input.root, branch, input.base));
      if (placed.outcome === "failed") return yield* end(placed.reason);
      if (input.issue && read.outcome === "failed") return yield* end(`the issue ${input.issue} cannot be read: ${read.reason}`);
      const setup = (ctx.setup = placed.value);
      const where =
        `The program's work is on the branch ${branch} of the root and of every repository; the roadmap is ` +
        `${setup.roadmap} in ${setup.worktree}.` +
        (issue ? ` The program on GitHub: ${issue}` : ` It is not on GitHub: ${read.reason}`);

      const milestone = yield* architect({ input, run, n, headline, branch, issue, setup, prompts, where, previous, end, asking });
      if (milestone.done) {
        const pulls = yield* land(true, milestone.note);
        yield* tell("notify", `the goal is reached, no further milestone. ${where}\n\n${milestone.note}${pulls}`);
        return { program: id, milestones: n - 1, branch, note: milestone.note };
      }

      yield* title(`${m} ${milestone.title}`);
      const ticket = issue
        ? yield* step(
            `gh-milestone-${n}`,
            { returns: S.String },
            subIssue(
              input.root,
              issue,
              marker("program", id, `m${n}`),
              `Milestone ${n}: ${milestone.title}`,
              `${milestone.task}\n\nMilestone ${n} of the program \`${id}\`, ${issue}.` +
                (before ? `\n\nThe milestone before it, ${before.issue}, was built in part and left out: ${before.rest}` : ""),
            ),
          )
        : null;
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
          `then the program builds on what it assumes.\n\n${milestone.decisions.map((d) => `- ${d}`).join("\n")}`
        : "";
      // An empty note with nothing left to the owner is no word: nothing is posted.
      const plan = [milestone.note.trim() && `💬 ${milestone.note.trim()}`, owed].filter(Boolean).join("\n\n");
      if (plan) {
        if (issue) {
          yield* step.try(`gh-push-plan-${n}`, { returns: S.Boolean }, push(input.root, branch, input.base ?? "HEAD"));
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
      // An epic of the milestone, from `base`, under the key `<id>/<m><suffix>`: the first from the program's branch,
      // one its stand sends back (lib/program-stand.mjs) from the branch of the epic before. `{ built, stored }`: its run, its result.
      const build = (suffix, task, base) =>
        Effect.gen(function* () {
          const name = `epic-${n}${suffix.replace("/", "-")}`;
          const built = yield* child(name, run.id, EPIC, `${id}/${m}${suffix}`, {
            ...(input.epic ?? {}),
            root: input.root,
            task,
            base,
            worktrees: setup.places,
            ...(ticket ? { issue: ticket, push: false } : {}),
            ...(input.thread ? { watcher: input.thread } : {}),
          }, { runId: run.id, cwd: input.root, issue, thread: input.thread, where }, (runId) =>
            Effect.flatMap(step(`${name}/kept`, { returns: S.Void }, Effect.asVoid(epicOf(run.id).set(runId))), () => title(`${m} · epic ${runId} · ${milestone.title}`)),
          );
          const stored = yield* step(
            `${name}/result`,
            { returns: S.NullOr(EpicResult) },
            Effect.map(resultOf(built.runId, EpicResult).get, (result) => (Option.isSome(result) ? result.value : null)),
          );
          return { built, stored };
        });
      const begun = milestone.fresh ? null : resumed?.value.left;
      const first = yield* build("", begun ? `${milestone.task}\n\n${begun}` : milestone.task, branch);
      const qa = { input, run, id, n, m, headline, issue, setup, milestone, ticket, prompts };
      // Checked on its stand, then settled; a stand that could not be checked is checked again when the owner says so.
      const shows = [];
      const heads = [];
      let checked = { ...first, next: undefined };
      // `verdict` leads the owner's report, the whole milestone in a word: loops that passed are no "passed" of a
      // milestone its stand failed or could not check.
      let passed, outcome, said, verdict, settled;
      // A stand that judged the whole task of a milestone its epic built only in part: no epic built it again.
      const cut =
        ", while its epic built only part of the milestone and left the rest out: the milestone did not fit one epic, " +
        "so no epic built it again, and the workflow's plan of it, not the code, needs a look";
      for (let round = 0; ; round++) {
        checked = yield* checkOf(qa, checked.built, checked.stored, build, checked.next);
        const { built, stored, failed, blocked } = checked;
        if (checked.seen) shows.push(checked.seen);
        heads.push(...checked.heads);
        passed = stored?.disposition === "passed" && !failed && !blocked;
        verdict = passed ? "✅ **Done**" : stored?.disposition === "passed" && !failed ? "⛔ **Not checked**" : "❌ **Not done**";
        said = stored
          ? `${stored.outcome}${failed ? "; its stand showed the task not done" + (stored.rest ? cut : "") : blocked ? `; ${blocked}` : ""}`
          : `its run ${built.runId} ${built.outcome} with no result`;
        outcome = stored ? `${stored.disposition}: ${said}` : said;
        settled = yield* settle({
          input,
          run,
          id,
          n,
          m,
          branch,
          headline,
          issue,
          read,
          setup,
          where,
          milestone,
          ticket,
          stored,
          passed,
          blocked,
          round,
          shown: checked.shown,
          seen: shows.join("\n\n"),
          outcome,
          publish,
          status,
          asking,
          end,
        });
        if (settled.choice !== "again") break;
      }
      const { built, stored } = checked;
      const seen = shows.join("\n\n");
      const { choice, reason, rest } = settled;

      // For the architect of the next milestone: the whole summary of the epic.
      const report =
        `Milestone ${n}, "${milestone.title}": ${outcome}. ` +
        (choice === "merge" ? `It is merged into ${branch}.` : `The owner dropped it: ${branch} is without its work, which stays on ${stored.branch}.`) +
        (ticket ? ` Its issue: ${ticket}` : "") +
        (reason ? `\nThe owner said: ${reason}` : "") +
        (choice === "merge" ? leftOut(rest) : "") +
        `\n\n${stored.summary ?? ""}` +
        (seen ? `\n\nWhat its stand showed:\n${seen}` : "");
      // For the owner, on the program's issue and in the thread: what was done and what they owe, in short; the rest
      // is on the milestone's issue. An epic that left no such head (its summary failed) is shown by its summary.
      const pulls = choice === "merge" ? yield* publish(`m${n}`, false) : "";
      const short =
        [
          `${verdict}: ${said}; ${choice === "merge" ? `merged into \`${branch}\`` : `dropped by the owner: its work stays on \`${stored.branch}\``}.` +
            `\n\n${stored.brief?.done ?? stored.summary ?? ""}`.trimEnd(),
          heads.length ? `🔎 **On its stand**\n\n${heads.map((h) => `- ${h}`).join("\n")}` : "",
          stored.brief?.owner.length ? `🙋 **Needs you**\n\n${stored.brief.owner.map((o) => `- ${o}`).join("\n")}` : "",
          choice === "merge" && rest ? `🧩 **Left for a later milestone**\n\n${rest}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");
      const more = ticket ? `\n\n📎 The plan, the whole summary and what its stand showed: ${ticket}` : "";
      // With the tokens its sessions spent (lib/usage.mjs); a count that fails leaves the report without them.
      if (issue) {
        const tokens = yield* step.try(
          `usage-${n}`,
          { returns: S.String },
          Effect.flatMap(exec("node", [fileURLToPath(new URL("./lib/usage.mjs", import.meta.url)), run.id], homedir()), (r) =>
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
      if (left <= 1) return yield* end(`"${milestone.title}"\n\n${short}${more}\n\nThe run's limit of milestones is reached; start the program again with "program": "${id}" to go on. ${where}`);
      const next = yield* step(
        "next",
        { returns: S.String },
        startRun(PROGRAM, `${id}/m${n + 1}`, {
          ...input,
          ...(issue ? { issue } : {}),
          program: id,
          milestone: n + 1,
          milestones: left - 1,
          report,
          before: choice === "merge" && ticket && rest ? { issue: ticket, rest } : null,
        }),
      );
      yield* tell("notify", `"${milestone.title}"\n\n${short}${pulls}${more}\n\nThe next milestone is the run ${next}. ${where}`);
      return { program: id, milestone: n, choice, next };
    }),
);
