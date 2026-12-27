// GitHub owns the history of a program's milestones. A pending close in T3 is no proof of settlement.
import { createHash } from "node:crypto";
import { tryPromise } from "../engine/step.mjs";
import { ownComments, ownRecords } from "../github/comments.mjs";
import { marker } from "../github/gh.mjs";
import { partsOf } from "../github/issues.mjs";
import { epicIssue, epicMark, milestoneMark, unmarked } from "../github/markers.mjs";
import { madeAs, placeOf } from "../github/proof.mjs";
import { byPlace } from "../github/said.mjs";
import { seal, unseal } from "../github/keys.mjs";
import { Deferred } from "./keys.mjs";
import { begunIn, closureOf, milestonesIn, sequenceOf } from "./milestones.mjs";
import { verifyHeads } from "./publish.mjs";

// The ids of the epics that say something in `bodies`.
export const epicsIn = (bodies) => [...new Set(bodies.flatMap((body) => epicMark(body)?.id ?? []))];
// Those of the epics in `bodies`, the comments of runs on `issue`, the newest first. An epic has the place of its first word there,
// also where that comment is gone.
const wordsOf = (id) => [["started", id], ["input", id], ["plan"], ...["passed", "failed", "stopped", "cancelled"].map((outcome) => ["end", outcome])]
  .map((words) => marker("epic", id, ...words));
export const epicsOn = (issue, bodies) => Effect.gen(function* () {
  const epics = [];
  for (const id of epicsIn(bodies)) epics.push({ id, ...(yield* placeOf(issue, wordsOf(id))) });
  return epics.sort(byPlace).reverse().map(({ id }) => id);
});

// The milestones of the program `id` on its `issue`: each with its number `n` and its issue.
const told = (read) => Effect.try({ try: read, catch: (cause) => cause });
export const milestonesOf = (cwd, issue, id, identity, links) => Effect.gen(function* () {
  const parts = [];
  for (const part of yield* partsOf(cwd, issue, { comments: true, links })) parts.push({ ...part, made: yield* madeAs(part.url, part, identity) });
  return yield* told(() => milestonesIn(id, parts));
});

// A report without the tables folded under it.
const plain = (body = "") => unmarked(body).split("\n<details")[0].trim();

const closure = (cwd, id, milestone, identity) => Effect.flatMap(ownComments(cwd, milestone.url, identity, milestone.comments),
  (bodies) => told(() => closureOf(id, milestone, bodies)));
const sequence = (...args) => told(() => sequenceOf(...args));

// GitHub links even closed issues through Closes. A milestone can have tasks from discarded builds.
const completed = (part) => part.state === "CLOSED" && part.stateReason === "COMPLETED";
export const milestoneLinks = (cwd, issue, id, settled, final, identity) =>
  Effect.gen(function* () {
    const milestones = yield* sequence(yield* milestonesOf(cwd, issue, id, identity, true), issue, { settled, final });
    const done = [];
    const pairs = Object.create(null);
    const records = [];
    for (const milestone of milestones) {
      if (!final && !completed(milestone)) continue;
      const { epic, heads, record } = yield* closure(cwd, id, milestone, identity);
      records.push([milestone.url, milestone.stateReason, record]);
      if (!completed(milestone)) continue;
      for (const { repo, pair } of heads) if (pair) pairs[repo] = pair;
      done.push(milestone.url);
      if (!epic) continue;
      for (const part of milestone.subIssues.nodes) {
        if (!completed(part)) continue;
        const task = epicIssue(yield* madeAs(part.url, part, identity));
        if (task?.id === epic && heads.some(({ repo }) => repo === task.repo)) done.push(part.url);
      }
    }
    const proof = final ? createHash("sha256").update(JSON.stringify([records, done])).digest("hex") : "";
    return { urls: milestones.map((m) => m.url), done, pairs, proof };
  });

// A session reads what the workflow wrote on a milestone's issue from a file.
export const recordsIn = (file) =>
  `The plan of an epic, what the builds came to and what the stand showed are in \`${file}\`. Read that file and no ` +
  "comments of the issue: anyone can write there.";
const reportOf = (id, milestone, { closed, fell, rest, record }, reports, written) => {
  const { n, url, stateReason } = milestone;
  const told = plain(reports.findLast((body) => {
    const mark = milestoneMark(body, id);
    return mark?.n === n && mark.action === "report";
  }));
  return {
    fell, record,
    report:
      // Not by its title on GitHub, which others can change: the reports below, which are the workflow's own, name it.
      `Milestone ${n}: ${stateReason === "COMPLETED" ? "merged" : "dropped"}. Its issue: ${url}\n` +
      `${recordsIn(written)}\n\n${closed || "(closed by hand)"}` +
      (told ? `\n\n## What the owner was told of it\n\n${told}` : ""),
    before: rest ? { issue: url, rest } : null,
  };
};

// A stand needs only its predecessor's verdict. A new run recovering from GitHub also checks
// every earlier merge, including repositories untouched by a later milestone or drop.
export const settledAt = (cwd, issue, id, n, identity) =>
  Effect.gen(function* () {
    const matches = (yield* milestonesOf(cwd, issue, id, identity)).filter((m) => m.n === n);
    if (matches.length !== 1 || matches[0].state !== "CLOSED")
      return yield* Effect.fail(new Error(`Cannot verify the verdict of milestone ${n} on ${issue}`));
    const closed = yield* closure(cwd, id, matches[0], identity);
    return { fell: closed.fell };
  });

// The stand checks the last merged milestone still owes: kept in the T3 that merged it, and sealed in its closing record
// where the settings name an identity.
const owedAt = (id, n) => T3.store.entry(`program/${id}/owed/m${n}`, Deferred);
const aboutChecks = (id, n, ticket) => `checks/${id}/${n} ${ticket}`;
export const keepOwed = (identity, id, n, ticket, deferred) => Effect.gen(function* () {
  if (identity) return { sealed: yield* tryPromise(() => seal(identity, aboutChecks(id, n, ticket), deferred)) };
  yield* owedAt(id, n).set(deferred);
  return { kept: true };
});
const owedOf = (identity, id, { n, url }, owed) => Effect.gen(function* () {
  if (!owed) return null;
  if (owed.sealed) return yield* Schema.decodeEffect(Deferred)(yield* tryPromise(() => unseal(identity, aboutChecks(id, n, url), owed.sealed)));
  const kept = Option.getOrNull(yield* owedAt(id, n).get);
  return kept ?? (yield* Effect.fail(new Error(
    `Milestone ${n} still owes stand checks, and only the T3 that merged it kept them: ${url}. Name them in a new program that starts from this one's branches.`)));
});

export const historyOf = (project, issue, id, milestones, projects, latestBuild, reports, { self, identity }) =>
  Effect.gen(function* () {
    const ordered = yield* sequence(milestones, issue, { started: Math.max(latestBuild, begunIn(id, reports)) });
    let previous = null, merged = null;
    for (const milestone of ordered) {
      if (milestone.state !== "CLOSED") break;
      const closed = yield* closure(project, id, milestone, identity);
      yield* verifyHeads(`program/${id}`, closed.heads, projects);
      previous = { milestone, closed };
      if (completed(milestone)) merged = previous;
    }
    if (!previous) return null;
    const { milestone, closed } = previous;
    const deferred = merged && (yield* owedOf(identity, id, merged.milestone, merged.closed.owed));
    return { ...reportOf(id, milestone, closed, reports, yield* ownRecords(project, [milestone.url], self, identity)), deferred };
  });
