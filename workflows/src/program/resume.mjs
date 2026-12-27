// What a run that goes on with a program reads and ends first: the program's runs and their tag, the runs that cannot go
// on, and where the program stands.
import { plainKey } from "../engine/keys.mjs";
import { tryPromise } from "../engine/step.mjs";
import { bullets } from "../engine/text.mjs";
import { ownComments, ownRecords } from "../github/comments.mjs";
import { adviseReopening } from "../github/issues.mjs";
import { milestoneMark } from "../github/markers.mjs";
import { checkGates } from "../project/scripts.mjs";
import { childrenOf, drainChildren, EPIC, LOOP, PROGRAM, runsOf, settled, showRun, startedRuns } from "../runs/runs.mjs";
import { reportersTo } from "./issue.mjs";
import { attemptOf, builtOf, Closing, closingOf, followUp, LoopIntent, MILESTONE_KEY, newestFirst, tagOf } from "./keys.mjs";
import { sourcesOf } from "./places.mjs";
import { syncProgram, verifyHeads } from "./publish.mjs";
import { stopStands } from "./stack.mjs";
import { successors, untagged } from "./stop.mjs";
import { epicsOn, historyOf, milestonesOf, recordsIn } from "./told.mjs";

const S = Schema;

// The runs that the program started to build its milestones: epics, and the review loops of a single repository. A program
// may hold both, when the product gained a repository on the way: newest first by their keys.
const milestoneBuilds = (id, branch, project) =>
  Effect.gen(function* () {
    const runs = [...(yield* startedRuns(EPIC, `${id}/m`)), ...(yield* startedRuns(LOOP, `${id}/m`))];
    const prefix = `${branch}/loops/`;
    const reserved = (yield* T3.store.entries(prefix, LoopIntent))
      .filter(({ value }) => value.project === project)
      .map(({ key }) => ({ id: "", workflow: LOOP, key: `${id}/${key.slice(prefix.length)}` }));
    return newestFirst([...runs.filter((r) => MILESTONE_KEY.test(r.key)), ...reserved.filter((r) => !runs.some((k) => k.key === r.key))]);
  });

// What a run that goes on with a program ends first. A run of the program or of its milestone's build that T3 has no
// version of any more never goes on. So it is cancelled with the run that waits for it, and what it would do itself (T3
// runs none of its code without the version) is done here: its loops cancelled, its stand stopped. Gives what it ended,
// and why, for the owner. Refused while any other run of the program is under way. A run whose id or tag only reads like the
// program's reports to another issue than `issue`, and nobody here ends it.
export const endStuck = (id, self, issue) =>
  Effect.gen(function* () {
    const pending = [];
    const { here } = yield* reportersTo(id, [issue]);
    const tagged = yield* runsOf({ workflow: PROGRAM, tag: tagOf(id) });
    const early = [...(yield* untagged(id)), ...(yield* successors(id))].filter((r) => !tagged.some((t) => t.id === r.id));
    for (const parent of [...tagged, ...early]) {
      if (parent.id === self || !(yield* here(parent.id))) continue;
      const current = parent.endedAt === null ? (yield* showRun(parent.id)).run : parent;
      if (current.status === "cancelled") {
        yield* settled(parent.id);
        yield* drainChildren(parent.id);
        // Cancellation can leave a stand behind, including one from a failed recovery.
        yield* stopStands(parent.id);
        continue;
      }
      if (current.endedAt !== null) continue;

      // A retired child stops only its own family. A build still working for a
      // retired program can leave useful work, so wait for it before replanning.
      const busy = [{ ...current, id: parent.id }];
      const retired = current.retired ? [...busy] : [];
      for (const owner of busy) {
        if (owner.workflow === LOOP) continue;
        for (const { run, link } of yield* childrenOf(owner.id)) {
          if (run?.endedAt !== null) continue;
          const child = (yield* showRun(run.id)).run;
          if (child.endedAt !== null) continue;
          const row = { ...child, id: run.id };
          if (child.retired) retired.push(row);
          const key = plainKey(link.key);
          if (key.startsWith(`${id}/m`) && MILESTONE_KEY.test(key)) busy.push(row);
        }
      }
      if (!retired.some((r) => r.workflow !== PROGRAM) && busy.some((r) => !r.retired))
        return yield* Effect.fail(
          new Error(
            `the program ${id} is still under way: ` +
              busy
                .map((r) => `${r.workflow} ${r.id} (${r.status}${r.retired ? ", which T3 cannot go on with" : r.status === "paused" ? `: resume it, \`t3 workflow resume ${r.id}\`` : ""})`)
                .join(", "),
          ),
        );
      // Cancel a build with its own reason before its parent can cancel it.
      for (const run of busy.reverse()) pending.push({ run, retired });
    }
    const ended = [];
    for (const { run: r, retired } of pending) {
      const reason = r.retired
        ? `the T3 server restarted without ${r.workflow}@${r.version}, the version the run started on, so it cannot go on ` +
          `(it was ${r.status})`
        : `it waited for ${retired.map((x) => `${x.workflow} ${x.id}`).join(", ")}, which cannot go on`;
      yield* T3.cancel(r.id, `the run ${self} goes on with the program: ${reason}`);
      let line = `${r.workflow} ${r.id}: ${reason}`;
      yield* settled(r.id);
      if (r.workflow !== LOOP) yield* drainChildren(r.id);
      if (r.workflow === PROGRAM) {
        const down = yield* stopStands(r.id);
        if (down) line += `; ${down}`;
      }
      ended.push(line);
    }
    return ended;
  });

// Where a program stands, for a run that goes on with it: by GitHub. A milestone that is settled is followed by the
// next one. One that is not (its build stopped, failed or was cancelled) is planned again under its number and on its
// issue. A build of the key `<id>/m<n>.<attempt>` then goes on with the work begun (`left`: left.mjs). `again` names
// what the attempt before left on GitHub, for the run to close.
export const Resume = S.Struct({
  milestone: S.Number,
  attempt: S.Number,
  report: S.NullOr(S.String),
  ...followUp,
  again: S.NullOr(S.Struct({ ticket: S.String, epic: S.String, how: S.String })),
  closing: S.optional(Closing),
  confirmed: S.optional(S.Boolean),
  builds: S.optional(S.Array(S.Struct({ id: S.String, workflow: S.String, key: S.String, inferred: S.optional(S.Boolean) }))),
  repos: S.Record(S.String, S.String),
  heads: S.Record(S.String, S.String),
});
export const resumeOf = (id, branch, project, base, issue, ended, self, { start, goal, identity } = {}) =>
  Effect.gen(function* () {
    const { repos, projects, bodies } = yield* sourcesOf(project, branch, issue, base, { start, goal, identity });
    const heads = Object.fromEntries(Object.entries(projects).map(([name, { base: head }]) => [name, head]));
    const writes = Object.values(projects).filter(({ base: head, local, tip }) => head === tip && local !== tip);
    if (writes.length) yield* tryPromise(() => checkGates(projects));
    const position = yield* positionOf(id, branch, project, issue, ended, projects, bodies, { self, identity });
    for (const source of writes) yield* syncProgram(branch, self, source);
    return { ...position, repos, heads };
  });

const positionOf = (id, branch, project, issue, ended, projects, bodies, { self, identity }) =>
  Effect.gen(function* () {
    const milestones = yield* milestonesOf(project, issue, id, identity);
    const attempts = yield* milestoneBuilds(id, branch, project);
    const latest = attempts.length ? attemptOf(attempts[0].key).n : 0;
    const n = milestones.length;
    const lastIssue = milestones.find((m) => m.n === n);
    const ticket = lastIssue?.url ?? null;
    const closing = Option.getOrNull(yield* closingOf(branch).get);
    const confirmed = lastIssue?.state === "CLOSED";
    // Whoever opens the closed milestone again on the advice of an error wants it closed with a new record.
    const unproven = (error) => Effect.andThen(closing && confirmed && error.reopen === closing.ticket ? adviseReopening(closing.ticket, closing.mark) : Effect.void, Effect.fail(error));
    const previous = yield* Effect.catch(historyOf(project, issue, id, milestones, projects, latest, bodies, { self, identity }), unproven);
    if (closing) {
      if (closing.n !== n || closing.ticket !== ticket || (confirmed && previous?.record !== closing.mark))
        return yield* unproven(Object.assign(new Error(`Published milestone ${closing.n} needs its original closing record. Check ${closing.ticket} and reopen it to finish delivery.`), { reopen: closing.ticket }));
      yield* verifyHeads(branch, closing.repos, projects);
      return { milestone: n, attempt: 1, report: null, again: null, closing, confirmed };
    }
    if (n === 0) return { milestone: 1, attempt: 1, report: null, again: null };
    if (lastIssue.state === "CLOSED")
      return { milestone: n + 1, attempt: 1, report: previous.report, before: previous.before, deferred: previous.deferred, again: null };

    // T3 has no continuation of a workflow run, so the position of the run that was cancelled cannot be taken up.
    // The milestone is planned again, and the work that run began is handed to the new plan.
    const said = yield* ownComments(project, ticket, identity);
    // Its builds: the runs T3 knows, then those it does not, by the epics that wrote on the milestone's issue and the
    // branches a review loop gets.
    const known = attempts.filter((r) => attemptOf(r.key).n === n);
    const tried = said.flatMap((body) => {
      const mark = milestoneMark(body, id);
      return mark?.n === n && /^(?:again|closed|(?:rework|builds|stand|e2e|qa|down)-[\w-]+)$/.test(mark.action) ? [mark.attempt] : [];
    });
    const attempt = Math.max(1, ...known.map((r) => attemptOf(r.key).attempt), ...tried);
    const told = (yield* epicsOn(ticket, said)).map((epic) => ({ id: epic, workflow: EPIC, key: `${id}/m${n}` }));
    // GitHub can recover remote tips without granting permission to shelve an unowned checkout.
    const loops = Array.from({ length: attempt }, (_, k) => ({ id: "", workflow: LOOP, key: `${id}/m${n}${k ? `.${k + 1}` : ""}`, inferred: true })).reverse();
    const builds = [...known, ...told.filter((r) => !known.some((k) => k.id === r.id)), ...loops.filter((r) => !known.some((k) => k.key === r.key))];

    const last = known[0] ?? told[0];
    const epic = known[0]?.id ? yield* Effect.orElseSucceed(builtOf(last, self, project), () => null) : null;
    const by = last?.workflow === LOOP ? "loop" : "epic";
    const how = epic
      ? `its ${by} ${last.id} ended ${epic.disposition}: ${epic.outcome}.${epic.repos.length ? ` Its work stays on ${epic.branch}` : " It left no work"}`
      : last && !last.id ? `the program reserved ${last.key} but no loop was recorded`
      : known[0]
        ? `its ${by} ${last.id} ended ${last.status} without an accepted result`
        : `T3 no longer holds the run that built it${last ? `, the epic ${last.id}` : ""}`;
    return {
      milestone: n,
      attempt: attempt + 1,
      report:
        `Milestone ${n} did not end, and this run plans it again, under its number and on its issue ${ticket}: ${how}.` +
        (ended.length ? `\nThis run ended what could not go on:\n${bullets(ended)}` : "") +
        `\n${recordsIn(yield* ownRecords(project, [ticket], self, identity))}` +
        `\nPublication may have stopped partway. Check each ${branch} for work already included.` +
        (epic ? `\n\n## The summary of its ${by}\n\n${epic.summary ?? ""}` : "") +
        // The milestone before this one, as the first attempt was told of it.
        (previous ? `\n\n## The milestone before it\n\n${previous.report}` : ""),
      before: previous?.before ?? null,
      deferred: previous?.deferred ?? null,
      again: { ticket, epic: last?.id ?? "", how },
      builds: builds.map(({ id, workflow, key, inferred }) => ({ id, workflow, key, ...(inferred && { inferred }) })),
    };
  });
