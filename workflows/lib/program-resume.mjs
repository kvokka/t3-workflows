// What a run that goes on with a program reads and ends first (program.mjs): the program's runs and their tag, the
// runs that cannot go on, and where the program stands.
import { homedir } from "node:os";
import { foundIssue, marker } from "./github.mjs";
import { Before, EPIC, LOOP, MILESTONE_KEY, PROGRAM, attemptOf, builtOf, fellOf, newestFirst, settledOf } from "./program-keys.mjs";
import { leftOf } from "./program-left.mjs";
import { setupOf } from "./program-places.mjs";
import { stopStands } from "./program-stack.mjs";
import { exec } from "./shell.mjs";

const S = Schema;

// The runs of T3 as the CLI lists them: only it says a run's version, and which runs T3 no longer has the version of
// (`retired`).
const listed = Effect.flatMap(exec("t3", ["workflow", "list", "--json"], homedir()), (r) =>
  r.code === 0 ? Effect.succeed(JSON.parse(r.stdout)) : Effect.fail(new Error(`t3 workflow list: ${r.out.trim()}`)),
);
// The runs that built the program's milestones: epics, and the review loops of a root that is the only repository. A
// program may hold both, when its root gained or lost a repository on the way: newest first by their keys.
const milestoneEpics = (id) =>
  Effect.gen(function* () {
    const runs = [...(yield* T3.runs({ workflow: EPIC, keyPrefix: `${id}/m` })), ...(yield* T3.runs({ workflow: LOOP, keyPrefix: `${id}/m` }))];
    return newestFirst(runs.filter((r) => MILESTONE_KEY.test(r.key)));
  });
// Every run of a program carries its tag. A run of an older version is found by its id or key, or, when it went on
// under the owner's key, by the epic of the program its title names while it waits.
export const tagOf = (id) => `program-${id}`;
const programRuns = (id) =>
  Effect.gen(function* () {
    const tagged = yield* T3.runs({ workflow: PROGRAM, tag: tagOf(id) });
    const epics = yield* milestoneEpics(id);
    const older = (yield* T3.runs({ workflow: PROGRAM })).filter(
      (r) =>
        !tagged.some((t) => t.id === r.id) &&
        (r.id.startsWith(id) || r.key.startsWith(`${id}/`) || epics.some((e) => r.title.includes(`epic ${e.id}`))),
    );
    return [...tagged, ...older];
  });
// The run a run of the program started last and waits for (its milestone's build, the loop of its end-to-end tests),
// for its `onEnd`: a cancel ends that one and no other.
export const epicOf = (runId) => T3.store.entry(`program-epics/${runId}`, S.String);

// What a run that goes on with a program ends first: a run of the program or of its milestone's build that T3 has no version of
// any more never goes on, so it is cancelled with the run that waits for it, and what its `onEnd` would do (T3 runs
// none without the version) is done here: its loops cancelled, its stand stopped. What it ended, and why, for the
// owner. Refused while any other run of the program is under way.
export const endStuck = (id, self) =>
  Effect.gen(function* () {
    const busy = [...(yield* programRuns(id)), ...(yield* milestoneEpics(id))].filter((r) => r.id !== self && r.endedAt === null);
    if (busy.length === 0) return [];
    const all = yield* listed;
    const of = (r) => all.find((l) => l.runId === r.id) ?? {};
    const retired = busy.filter((r) => of(r).retired);
    // One milestone's build runs at a time, and its program's run waits for it: one of them retired stops both. A
    // program's run retired while its build still works is waited for: the build's end may be good work.
    // shortcut: a build that ends after its program's run was retired is planned again; take its result over (the
    // owner's merge question) once that happens.
    if (!retired.some((r) => r.workflow !== PROGRAM) && retired.length < busy.length)
      return yield* Effect.fail(
        new Error(
          `the program ${id} is still under way: ` +
            busy
              .map((r) => `${r.workflow} ${r.id} (${r.status}${of(r).retired ? ", which T3 cannot go on with" : r.status === "paused" ? `: resume it, \`t3 workflow resume ${r.id}\`` : ""})`)
              .join(", "),
        ),
      );
    const why = (r) =>
      of(r).retired
        ? `the T3 server restarted without ${r.workflow}@${of(r).version}, the version the run started on, so it cannot go on ` +
          `(it was ${r.status}${of(r).detail ? `: ${of(r).detail}` : ""})`
        : `it waited for ${retired.map((x) => `${x.workflow} ${x.id}`).join(", ")}, which cannot go on`;
    const ended = [];
    // The build first: a program's run cancelled first would cancel it with its own reason.
    for (const r of [...busy.filter((r) => r.workflow !== PROGRAM), ...busy.filter((r) => r.workflow === PROGRAM)]) {
      const reason = why(r);
      yield* T3.cancel(r.id, `the run ${self} goes on with the program: ${reason}`);
      let line = `${r.workflow} ${r.id}: ${reason}`;
      if (of(r).retired) {
        for (const loop of yield* T3.runs({ workflow: LOOP, keyPrefix: `${r.id}/` }))
          if (loop.endedAt === null) yield* T3.cancel(loop.id, `the run ${r.id} that started it cannot go on: ${reason}`);
        const down = yield* stopStands(r.id);
        if (down) line += `; ${down.said}`;
      }
      ended.push(line);
    }
    return ended;
  });

// Where a program stands, for a run that goes on with it. A milestone that is settled is followed by the next one. One
// that is not (its build stopped, failed or was cancelled) is planned again under its number and on its issue, by a
// build of the key `<id>/m<n>.<attempt>`, which goes on with the work begun (`left`: lib/program-left.mjs); `again`
// names what the attempt before left on GitHub, for the run to close.
export const Resume = S.Struct({
  milestone: S.Number,
  attempt: S.Number,
  report: S.NullOr(S.String),
  before: S.optional(S.NullOr(Before)),
  again: S.NullOr(S.Struct({ ticket: S.String, epic: S.String, how: S.String })),
  left: S.optional(S.NullOr(S.String)),
});
export const resumeOf = (id, branch, root, base, issue, ended) =>
  Effect.gen(function* () {
    const epics = yield* milestoneEpics(id);
    if (epics.length === 0) return { milestone: 1, attempt: 1, report: null, again: null };
    const last = epics[0];
    const { n, attempt } = attemptOf(last.key);
    const epic = yield* builtOf(last, root);
    const by = last.workflow === LOOP ? "loop" : "epic";
    // A program run of an older version kept no record of a milestone settled: its epic's work in the program's
    // branch is taken for a merge. The epics of those runs are of version 16 or older, and no review loop is among them.
    let settled = Option.getOrNull(yield* settledOf(id, n).get);
    if (settled === null && last.workflow === EPIC && epic?.repos.length && ((yield* listed).find((l) => l.runId === last.id)?.version ?? 0) <= 16) {
      let merged = true;
      for (const { path, head } of epic.repos) merged &&= (yield* exec("git", ["merge-base", "--is-ancestor", head, branch], path)).code === 0;
      if (merged) settled = "merged";
    }
    // A review loop's result names no issue: the milestone's is found by its marker.
    const ticket = epic?.issue ?? (issue ? ((yield* foundIssue(root, marker("program", id, `m${n}`)))?.url ?? null) : null);
    // The milestone whose stand did not hold its work: its architect is told of it as the run that settled it told it.
    const fell = Option.getOrNull(yield* fellOf(id).get);
    if (settled && epic)
      return {
        milestone: n + 1,
        attempt: 1,
        report:
          `Milestone ${n}: ${fell?.milestone === n ? fell.outcome : `${epic.disposition}: ${epic.outcome}`}. ` +
          (settled === "merged" ? `It is merged into ${branch}.` : `The owner dropped it: ${branch} is without its work, which stays on ${epic.branch}.`) +
          (ticket ? ` Its issue: ${ticket}` : "") +
          (settled === "merged" ? leftOut(epic.rest) : "") +
          `\n\n${epic.summary ?? ""}` +
          (fell?.milestone === n ? showed(fell.seen) : ""),
        before: settled === "merged" && ticket && epic.rest ? { issue: ticket, rest: epic.rest } : null,
        again: null,
      };
    const how = epic
      ? `its ${by} ${last.id} ended ${epic.disposition}: ${epic.outcome}. It is not merged: its work stays on ${epic.branch}`
      : `its ${by} ${last.id} ended ${last.status}${last.detail ? ` (${last.detail})` : ""} with no result. Nothing of it is merged`;
    // The folders back on the program's branch first: what a stopped session had not committed goes to a stash.
    const { places } = yield* setupOf(root, branch, base);
    const left = yield* leftOf(places, branch, epics.filter((r) => attemptOf(r.key).n === n));
    // The milestone before this one, as its own attempt was told of it.
    const prior = epics.find((r) => attemptOf(r.key).n === n - 1);
    const told = prior ? yield* builtOf(prior, root) : null;
    return {
      milestone: n,
      attempt: attempt + 1,
      report:
        `Milestone ${n} did not end, and this run plans it again, under its number` +
        (ticket ? ` and on its issue ${ticket}` : "") +
        `: ${how}.` +
        (ended.length ? `\nThis run ended what could not go on:\n${ended.map((e) => `- ${e}`).join("\n")}` : "") +
        (ticket ? `\nWhat its stand showed if it came to one, and the plan of an epic, are comments on that issue.` : "") +
        (left ? `\nGo on with it. The workflow puts this under the milestone's task:\n\n${left}` : `\nIt left no work in a repository.`) +
        (epic ? `\n\n## The summary of its ${by}\n\n${epic.summary ?? ""}` : "") +
        (fell?.milestone === n - 1 ? `\n\n## Milestone ${n - 1}, the one before it\n\nIt ended so: ${fell.outcome}.${showed(fell.seen)}` : ""),
      before: told?.issue && told.rest && Option.getOrNull(yield* settledOf(id, n - 1).get) !== "dropped" ? { issue: told.issue, rest: told.rest } : null,
      again: ticket ? { ticket, epic: last.id, how } : null,
      left,
    };
  });

// What the architect of the next milestone is told of a milestone: what its stand showed, and what its epic left out
// when it built a part.
export const showed = (seen) => (seen ? `\n\nWhat its stand showed:\n${seen}` : "");
export const leftOut = (rest) => (rest ? `\nIts epic built a part of it and left out, for a later milestone: ${rest}` : "");
