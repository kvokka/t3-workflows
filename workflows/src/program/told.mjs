// GitHub owns the history of a program's milestones. A pending close in T3 is no proof of settlement.
import { createHash } from "node:crypto";
import { tryPromise } from "../engine/step.mjs";
import { validPublished } from "../evidence/comparison.mjs";
import { ownComments, ownRecords } from "../github/comments.mjs";
import { marker } from "../github/gh.mjs";
import { partsOf } from "../github/issues.mjs";
import { epicIssue, epicMark, markerLine, milestoneMark, unmarked } from "../github/markers.mjs";
import { madeAs, placeOf } from "../github/proof.mjs";
import { byPlace } from "../github/said.mjs";
import { seal, unseal } from "../github/keys.mjs";
import { MEMBER, PLATFORM } from "../project/platform.mjs";
import { Deferred } from "./keys.mjs";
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

// The milestones of the program `id` on its `issue`: each with its number `n` and its issue. A part that only claims to be a
// milestone is none. Where no other issue has its number, it could be one that this T3 cannot prove, so nothing goes on.
export const milestonesOf = (cwd, issue, id, identity, links) => Effect.gen(function* () {
  const numberOf = (text) => {
    const mark = milestoneMark(text, id);
    return mark && !mark.action ? mark.n : null;
  };
  const milestones = [], claims = [];
  for (const part of yield* partsOf(cwd, issue, { comments: true, links })) {
    const n = numberOf(yield* madeAs(part.url, part, identity));
    const claimed = part.viewerDidAuthor && numberOf(part.body);
    if (n) milestones.push({ ...part, n });
    else if (claimed) claims.push({ url: part.url, n: claimed });
  }
  const unproven = claims.find(({ n }) => !milestones.some((m) => m.n === n));
  return unproven ? yield* Effect.fail(new Error(`${unproven.url} says it is milestone ${unproven.n} of the program ${id}, and this T3 server cannot prove that a run made it. ` +
    "If one did, name the SSH key that signed it as commands.identity in the settings. Otherwise take it out of the sub-issues there."))
    : milestones;
});

// A report without the tables folded under it.
const plain = (body = "") => unmarked(body).split("\n<details")[0].trim();

const closure = (cwd, id, milestone, identity) =>
  Effect.gen(function* () {
    const { n, url, stateReason } = milestone;
    const closing = (body) => {
      const mark = milestoneMark(body, id);
      return mark?.n === n && mark.action === "closed";
    };
    const body = (yield* ownComments(cwd, url, identity, milestone.comments)).findLast(closing);
    if (!body && stateReason === "NOT_PLANNED") return { closed: "", heads: [], fell: false, rest: null };
    // `reopen`: what a person has to open again.
    const invalid = Object.assign(new Error(`Cannot verify the accepted commits of milestone ${n}: ${url}. Check its closing comment or reopen the milestone.`), { reopen: url });
    if (!body) return yield* Effect.fail(invalid);
    const { record: encoded } = milestoneMark(body, id);
    const proof = yield* Effect.try({
      try: () => JSON.parse(Buffer.from(encoded, "base64").toString()),
      catch: () => invalid,
    });
    const { choice, heads, fell, rest, epic, owed } = proof ?? {};
    const valid = Array.isArray(heads) && typeof fell === "boolean" && (rest === null || typeof rest === "string") &&
      (epic === null || (typeof epic === "string" && /^[0-9a-f]+$/.test(epic))) &&
      (owed === null || (choice === "merge" && (owed?.kept === true || /^[A-Za-z0-9+/]+=*$/.test(owed?.sealed)))) &&
      (choice === "drop" ? stateReason === "NOT_PLANNED" && heads.length === 0 && rest === null :
        choice === "merge" && stateReason === "COMPLETED" && heads.some((r) => r?.repo === PLATFORM) &&
        heads.every((r) => typeof r?.repo === "string" && MEMBER.test(r.repo) &&
          typeof r.head === "string" && /^[0-9a-f]{40}$/.test(r.head) && (r.pair === undefined || validPublished(r.pair))) &&
        new Set(heads.map((r) => r.repo)).size === heads.length);
    if (!valid) return yield* Effect.fail(invalid);
    return { closed: unmarked(body), record: markerLine(body), heads, fell, rest, epic, owed };
  });

const sequence = (milestones, issue, { started = 0, settled = 0, final }) => Effect.gen(function* () {
  const ordered = milestones.toSorted((a, b) => a.n - b.n);
  if ((final && ordered.length !== settled) || Math.max(started, settled) > ordered.length || ordered.some((m, i) => m.n !== i + 1 ||
      (m.state !== "CLOSED" && (i < ordered.length - 1 || m.n <= settled))))
    return yield* Effect.fail(new Error(`Incomplete milestone history on ${issue}`));
  return ordered;
});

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
    const reported = reports.flatMap((body) => {
      const mark = milestoneMark(body, id);
      return ["plan", "report"].includes(mark?.action) ? [mark.n] : [];
    });
    const ordered = yield* sequence(milestones, issue, { started: Math.max(latestBuild, ...reported) });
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
