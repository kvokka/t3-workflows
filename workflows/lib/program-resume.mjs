// What a run that goes on with a program reads and ends first (program.mjs): the program's runs and their tag, the
// runs that cannot go on, and where the program stands.
import { readConfig } from "./epic-repos.mjs";
import { ownComments } from "./github.mjs";
import { Before, EPIC, MILESTONE_KEY, PROGRAM, attemptOf, branchOf, builtOf, newestFirst, tagOf } from "./program-keys.mjs";
import { leftOf } from "./program-left.mjs";
import { recover, setupOf } from "./program-places.mjs";
import { syncProgram } from "./program-publish.mjs";
import { stopStands } from "./program-stack.mjs";
import { epicsIn, historyOf, milestonesOf, settledAt } from "./program-told.mjs";
import { LOOP, bullets, drainLoops, hasBranch, runsOf, settled, showRun } from "./shell.mjs";

const S = Schema;

// The runs that built the program's milestones: epics, and the review loops of a root that is the only repository. A
// program may hold both, when its root gained or lost a repository on the way: newest first by their keys.
export const milestoneEpics = (id) =>
  Effect.gen(function* () {
    const runs = [...(yield* runsOf({ workflow: EPIC, keyPrefix: `${id}/m` })), ...(yield* runsOf({ workflow: LOOP, keyPrefix: `${id}/m` }))];
    return newestFirst(runs.filter((r) => MILESTONE_KEY.test(r.key)));
  });

// What a run that goes on with a program ends first: a run of the program or of its milestone's build that T3 has no version of
// any more never goes on, so it is cancelled with the run that waits for it, and what it would do itself (T3 runs none
// of its code without the version) is done here: its loops cancelled, its stand stopped. What it ended, and why, for the
// owner. Refused while any other run of the program is under way.
export const endStuck = (id, self) =>
  Effect.gen(function* () {
    const runs = [...(yield* runsOf({ workflow: PROGRAM, tag: tagOf(id) })), ...(yield* milestoneEpics(id))];
    const busy = [];
    const cancelled = [];
    for (const { id, endedAt, status } of runs) {
      if (id === self) continue;
      if (endedAt !== null) {
        if (status === "cancelled") cancelled.push(id);
        continue;
      }
      const { run } = yield* showRun(id);
      if (run.status === "cancelled") cancelled.push(id);
      else if (run.endedAt === null) busy.push({ ...run, id });
    }
    for (const id of cancelled) {
      yield* settled(id);
      yield* drainLoops(id);
    }
    if (busy.length === 0) return [];
    const retired = busy.filter((r) => r.retired);
    for (const parent of busy.filter((r) => r.workflow !== LOOP))
      for (const loop of yield* runsOf({ workflow: LOOP, keyPrefix: `${parent.id}/` })) {
        if (loop.endedAt !== null) continue;
        const { run } = yield* showRun(loop.id);
        if (run.retired) retired.push({ ...run, id: loop.id });
      }
    // One milestone's build runs at a time, and its program's run waits for it: one of them retired stops both. A
    // program's run retired while its build still works is waited for: the build's end may be good work.
    // shortcut: a build that ends after its program's run was retired is planned again; take its result over (the
    // owner's merge question) once that happens.
    if (!retired.some((r) => r.workflow !== PROGRAM) && busy.some((r) => !r.retired))
      return yield* Effect.fail(
        new Error(
          `the program ${id} is still under way: ` +
            busy
              .map((r) => `${r.workflow} ${r.id} (${r.status}${r.retired ? ", which T3 cannot go on with" : r.status === "paused" ? `: resume it, \`t3 workflow resume ${r.id}\`` : ""})`)
              .join(", "),
        ),
      );
    const why = (r) =>
      r.retired
        ? `the T3 server restarted without ${r.workflow}@${r.version}, the version the run started on, so it cannot go on ` +
          `(it was ${r.status}${r.detail ? `: ${r.detail}` : ""})`
        : `it waited for ${retired.map((x) => `${x.workflow} ${x.id}`).join(", ")}, which cannot go on`;
    const ended = [];
    // The build first: a program's run cancelled first would cancel it with its own reason.
    for (const r of [...busy.filter((r) => r.workflow !== PROGRAM), ...busy.filter((r) => r.workflow === PROGRAM)]) {
      const reason = why(r);
      yield* T3.cancel(r.id, `the run ${self} goes on with the program: ${reason}`);
      let line = `${r.workflow} ${r.id}: ${reason}`;
      yield* settled(r.id);
      if (r.workflow !== LOOP) yield* drainLoops(r.id);
      if (r.retired && r.workflow === PROGRAM) {
        const down = yield* stopStands(r.id);
        if (down) line += `; ${down.said}`;
      }
      ended.push(line);
    }
    return ended;
  });

// Where a program stands, for a run that goes on with it: by GitHub, or by T3 when the program is not there. A milestone
// that is settled is followed by the next one. One that is not (its build stopped, failed or was cancelled) is planned
// again under its number and on its issue, by a build of the key `<id>/m<n>.<attempt>`, which goes on with the work
// begun (`left`: lib/program-left.mjs); `again` names what the attempt before left on GitHub, for the run to close.
export const Resume = S.Struct({
  milestone: S.Number,
  attempt: S.Number,
  report: S.NullOr(S.String),
  before: S.optional(S.NullOr(Before)),
  again: S.NullOr(S.Struct({ ticket: S.String, epic: S.String, how: S.String })),
  left: S.optional(S.NullOr(S.String)),
});
export const resumeOf = (id, branch, root, base, issue, ended, self) =>
  Effect.gen(function* () {
    const origins = new Map();
    const sync = (name, path) => Effect.gen(function* () {
      if (issue) origins.set(name, yield* syncProgram(path, branch, self));
      else yield* recover(path, [branch]);
    });
    yield* sync("root", root);
    const { repos } = yield* readConfig(root, false, (yield* hasBranch(root, branch)) ? branch : base);
    const paths = { root, ...Object.fromEntries(Object.entries(repos).map(([name, repo]) => [name, repo.path])) };
    for (const [name, path] of Object.entries(paths)) if (name !== "root") yield* sync(name, path);
    const milestones = issue ? yield* milestonesOf(root, issue, id) : [];
    const runs = yield* milestoneEpics(id);
    const latest = runs.length ? attemptOf(runs[0].key).n : 0;
    const previous = issue ? yield* historyOf(root, issue, id, milestones, paths, origins, latest) : null;
    const n = issue ? milestones.length : latest;
    if (n === 0) return { milestone: 1, attempt: 1, report: null, again: null };
    const lastIssue = milestones.find((m) => m.n === n);
    const settled = issue ? (lastIssue.state === "CLOSED" ? previous : null) : yield* settledAt(root, issue, id, n);
    if (settled) return { milestone: n + 1, attempt: 1, report: settled.report, before: settled.before, again: null };

    const ticket = lastIssue?.url ?? null;
    const said = ticket ? yield* ownComments(root, ticket) : [];
    // Its builds: the runs T3 knows, then those it does not, by the epics that wrote on the milestone's issue and the
    // branches a review loop gets.
    const known = runs.filter((r) => attemptOf(r.key).n === n);
    const tried = said.flatMap((body) => new RegExp(`<!-- t3 program ${id} m${n}\\.(\\d+) `).exec(body)?.[1] ?? []);
    const attempt = Math.max(1, ...known.map((r) => attemptOf(r.key).attempt), ...tried.map(Number));
    const told = epicsIn(said).map((epic) => ({ id: epic, workflow: EPIC, key: `${id}/m${n}` }));
    const loops = Array.from({ length: attempt }, (_, k) => ({ id: "", workflow: LOOP, key: `${id}/m${n}${k ? `.${k + 1}` : ""}` })).reverse();
    const builds = [...known, ...told.filter((r) => !known.some((k) => k.id === r.id)), ...loops.filter((r) => !known.some((k) => k.key === r.key))];
    for (const path of Object.values(paths)) yield* recover(path, builds.map(branchOf));

    const last = known[0] ?? told[0];
    const epic = known[0] ? yield* Effect.orElseSucceed(builtOf(last, root), () => null) : null;
    const by = last?.workflow === LOOP ? "loop" : "epic";
    const how = epic
      ? `its ${by} ${last.id} ended ${epic.disposition}: ${epic.outcome}. Its work stays on ${epic.branch}`
      : known[0]
        ? `its ${by} ${last.id} ended ${last.status}${last.detail ? ` (${last.detail})` : ""} with no result`
        : `T3 no longer holds the run that built it${last ? `, the epic ${last.id}` : ""}`;
    // The folders back on the program's branch first: what a stopped session had not committed goes to a stash.
    const { places } = yield* setupOf(root, branch, base, self);
    const left = yield* leftOf(places, branch, builds);
    // The milestone before this one, as the first attempt was told of it.
    const prior = issue ? previous : yield* settledAt(root, issue, id, n - 1);
    return {
      milestone: n,
      attempt: attempt + 1,
      report:
        `Milestone ${n} did not end, and this run plans it again, under its number` +
        (ticket ? ` and on its issue ${ticket}` : "") +
        `: ${how}.` +
        (ended.length ? `\nThis run ended what could not go on:\n${bullets(ended)}` : "") +
        (ticket ? `\nWhat its stand showed if it came to one, and the plan of an epic, are comments on that issue.` : "") +
        (ticket ? `\nPublication may have stopped partway. Check each ${branch} for work already included.` : "") +
        (left ? `\nGo on with it. The workflow puts this under the milestone's task:\n\n${left}` : `\nNo work was found outside the program branches.`) +
        (epic ? `\n\n## The summary of its ${by}\n\n${epic.summary ?? ""}` : "") +
        (prior ? `\n\n## The milestone before it\n\n${prior.report}` : ""),
      before: prior?.before ?? null,
      again: ticket ? { ticket, epic: last?.id ?? "", how } : null,
      left,
    };
  });
