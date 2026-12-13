// What a run that goes on with a program reads and ends first (program.mjs): the program's runs and their tag, the
// runs that cannot go on, and where the program stands.
import { ownComments } from "./github.mjs";
import { milestoneMark } from "./markers.mjs";
import { Closing, EPIC, LoopIntent, MILESTONE_KEY, PROGRAM, attemptOf, builtOf, closingOf, followUp, newestFirst, tagOf } from "./program-keys.mjs";
import { sourcesOf } from "./program-places.mjs";
import { syncProgram, verifyHeads } from "./program-publish.mjs";
import { checkProjects } from "./project.mjs";
import { stopStands } from "./program-stack.mjs";
import { epicsIn, historyOf, milestonesOf, settledAt } from "./program-told.mjs";
import { LOOP, bullets, childrenOf, drainChildren, runsOf, settled, showRun } from "./shell.mjs";

const S = Schema;

// The runs that built the program's milestones: epics, and the review loops of a root that is the only repository. A
// program may hold both, when its root gained a repository on the way: newest first by their keys.
const milestoneBuilds = (id, branch, root) =>
  Effect.gen(function* () {
    const runs = [...(yield* runsOf({ workflow: EPIC, keyPrefix: `${id}/m` })), ...(yield* runsOf({ workflow: LOOP, keyPrefix: `${id}/m` }))];
    const prefix = `${branch}/loops/`;
    const reserved = (yield* T3.store.entries(prefix, LoopIntent))
      .filter(({ value }) => value.root === root)
      .map(({ key }) => ({ id: "", workflow: LOOP, key: `${id}/${key.slice(prefix.length)}` }));
    return newestFirst([...runs.filter((r) => MILESTONE_KEY.test(r.key)), ...reserved.filter((r) => !runs.some((k) => k.key === r.key))]);
  });

// What a run that goes on with a program ends first: a run of the program or of its milestone's build that T3 has no version of
// any more never goes on, so it is cancelled with the run that waits for it, and what it would do itself (T3 runs none
// of its code without the version) is done here: its loops cancelled, its stand stopped. What it ended, and why, for the
// owner. Refused while any other run of the program is under way.
export const endStuck = (id, self) =>
  Effect.gen(function* () {
    const pending = [];
    for (const parent of yield* runsOf({ workflow: PROGRAM, tag: tagOf(id) })) {
      if (parent.id === self) continue;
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
        for (const { run } of yield* childrenOf(owner.id)) {
          if (run?.endedAt !== null) continue;
          const child = (yield* showRun(run.id)).run;
          if (child.endedAt !== null) continue;
          const row = { ...child, id: run.id };
          if (child.retired) retired.push(row);
          if (run.key.startsWith(`${id}/m`) && MILESTONE_KEY.test(run.key)) busy.push(row);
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

// Where a program stands, for a run that goes on with it: by GitHub, or by T3 when the program is not there. A milestone
// that is settled is followed by the next one. One that is not (its build stopped, failed or was cancelled) is planned
// again under its number and on its issue, by a build of the key `<id>/m<n>.<attempt>`, which goes on with the work
// begun (`left`: lib/program-left.mjs); `again` names what the attempt before left on GitHub, for the run to close.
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
  roadmap: S.String,
  heads: S.Record(S.String, S.String),
});
export const resumeOf = (id, branch, root, base, issue, ended, self, { initialRoot, goal } = {}) =>
  Effect.gen(function* () {
    const { repos, roadmap, projects, bodies } = yield* sourcesOf(root, branch, issue, base, { initialRoot, goal });
    const heads = Object.fromEntries(Object.entries(projects).map(([name, project]) => [name, project.base]));
    const writes = Object.values(projects).filter(({ base, local, tip }) => base === tip && local !== tip);
    if (writes.length)
      yield* Effect.tryPromise({ try: () => checkProjects(projects), catch: (cause) => cause });
    const position = yield* positionOf(id, branch, root, issue, ended, projects, bodies);
    for (const project of writes) yield* syncProgram(branch, self, project);
    return { ...position, repos, roadmap, heads };
  });

const positionOf = (id, branch, root, issue, ended, projects, bodies) =>
  Effect.gen(function* () {
    const milestones = issue ? yield* milestonesOf(root, issue, id) : [];
    const attempts = yield* milestoneBuilds(id, branch, root);
    const latest = attempts.length ? attemptOf(attempts[0].key).n : 0;
    const previous = issue ? yield* historyOf(root, issue, id, milestones, projects, latest, bodies) : null;
    const n = issue ? milestones.length : latest;
    const lastIssue = milestones.find((m) => m.n === n);
    const ticket = lastIssue?.url ?? null;
    const closing = issue && Option.getOrNull(yield* closingOf(branch).get);
    if (closing) {
      const confirmed = lastIssue?.state === "CLOSED";
      if (closing.n !== n || closing.ticket !== ticket || (confirmed && previous?.record !== closing.mark))
        return yield* Effect.fail(new Error(`Published milestone ${closing.n} needs its original closing record. Check ${closing.ticket} and reopen it to finish delivery.`));
      yield* verifyHeads(branch, closing.repos, projects);
      return { milestone: n, attempt: 1, report: null, again: null, closing, confirmed };
    }
    if (n === 0) return { milestone: 1, attempt: 1, report: null, again: null };
    const settled = issue ? (lastIssue.state === "CLOSED" ? previous : null) : yield* settledAt(root, issue, id, n);
    if (settled) return { milestone: n + 1, attempt: 1, report: settled.report, before: settled.before, deferred: settled.deferred, again: null };

    const said = ticket ? yield* ownComments(root, ticket) : [];
    // Its builds: the runs T3 knows, then those it does not, by the epics that wrote on the milestone's issue and the
    // branches a review loop gets.
    const known = attempts.filter((r) => attemptOf(r.key).n === n);
    const tried = said.flatMap((body) => {
      const mark = milestoneMark(body, id);
      return mark?.n === n && /^(?:again|closed|(?:rework|builds|stand|e2e|qa|down)-[\w-]+)$/.test(mark.action) ? [mark.attempt] : [];
    });
    const attempt = Math.max(1, ...known.map((r) => attemptOf(r.key).attempt), ...tried);
    const told = epicsIn(said).map((epic) => ({ id: epic, workflow: EPIC, key: `${id}/m${n}` }));
    // GitHub can recover remote tips without granting permission to shelve an unowned checkout.
    const loops = issue ? Array.from({ length: attempt }, (_, k) => ({ id: "", workflow: LOOP, key: `${id}/m${n}${k ? `.${k + 1}` : ""}`, inferred: true })).reverse() : [];
    const builds = [...known, ...told.filter((r) => !known.some((k) => k.id === r.id)), ...loops.filter((r) => !known.some((k) => k.key === r.key))];

    const last = known[0] ?? told[0];
    const epic = known[0]?.id ? yield* Effect.orElseSucceed(builtOf(last, root), () => null) : null;
    const by = last?.workflow === LOOP ? "loop" : "epic";
    const how = epic
      ? `its ${by} ${last.id} ended ${epic.disposition}: ${epic.outcome}. Its work stays on ${epic.branch}`
      : last && !last.id ? `the program reserved ${last.key} but no loop was recorded`
      : known[0]
        ? `its ${by} ${last.id} ended ${last.status} without an accepted result`
        : `T3 no longer holds the run that built it${last ? `, the epic ${last.id}` : ""}`;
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
        (epic ? `\n\n## The summary of its ${by}\n\n${epic.summary ?? ""}` : "") +
        (prior ? `\n\n## The milestone before it\n\n${prior.report}` : ""),
      before: prior?.before ?? null,
      deferred: prior?.deferred ?? null,
      again: ticket ? { ticket, epic: last?.id ?? "", how } : null,
      builds: builds.map(({ id, workflow, key, inferred }) => ({ id, workflow, key, ...(inferred && { inferred }) })),
    };
  });
