// GitHub owns the history of a program's milestones. A pending close in T3 is no proof of settlement.
// Programs outside GitHub keep their history in T3's store (`settledOf` of lib/program-keys.mjs).
import { createHash } from "node:crypto";
import { fitsMarker, marker, ownComments, partsOf } from "./github.mjs";
import { verifyHeads } from "./program-publish.mjs";
import { validPublished } from "./comparison.mjs";
import { settledOf } from "./program-keys.mjs";

// The ids of the epics that say something in `bodies` (comments, oldest first), the newest first.
export const epicsIn = (bodies) => [...new Set(bodies.flatMap((body) => /<!-- t3 epic ([0-9a-f]+)/.exec(body)?.[1] ?? []))].reverse();

// The milestones of the program `id` on its `issue`: each with its number `n` and its issue.
export const milestonesOf = (cwd, issue, id, links) =>
  Effect.map(partsOf(cwd, issue, { last: true, links }), (parts) =>
    parts.flatMap((part) => {
      if (!part.viewerDidAuthor) return [];
      const n = new RegExp(`<!-- t3 program ${id} m(\\d+) -->$`).exec(part.body.trimEnd())?.[1];
      return n ? [{ ...part, n: Number(n) }] : [];
    }),
  );

// What a comment says to a reader: without its marker and the tables folded under a report.
const plain = (body = "") => body.split("\n<details")[0].replace(/<!-- t3 [^>]*-->/g, "").trim();

// GitHub folds newlines in comment bodies. The record keeps the exact remaining task
// and the accepted revisions independently of Markdown and the owner's wording.
export const closureMark = (id, m, choice, fell, repos, rest, epic = null, pairs) => {
  const heads = choice === "merge" ? repos.map(({ repo, head }) =>
    ({ repo, head, ...(pairs?.[repo] && { pair: pairs[repo] }) })) : [];
  const proof = { choice, fell, heads, rest: choice === "merge" ? rest : null, epic: choice === "merge" ? epic : null };
  return marker("program", id, m, "closed", Buffer.from(JSON.stringify(proof)).toString("base64"));
};

// The epic plans before its commit IDs exist. Their encoded size is fixed.
export const closureError = (waited, names, rest, epic) => {
  const [id, m] = waited.key.split("/");
  const repos = names.map((repo) => ({ repo, head: "0".repeat(40) }));
  return fitsMarker(closureMark(id, m, "merge", false, repos, rest?.trim() || null, epic)) ? null :
    "The milestone record exceeds the GitHub comment limit. Shorten rest or link the remaining task in the roadmap.";
};

const closure = (cwd, id, milestone) =>
  Effect.gen(function* () {
    const { n, url, stateReason } = milestone;
    const mark = new RegExp(`<!-- t3 program ${id} m${n}(?:\\.\\d+)? closed ([^\\n]*) -->$`);
    // The closing record is normally last. Later comments require the full paginated read.
    const last = milestone.comments?.nodes.at(-1);
    const body = last?.viewerDidAuthor && !last.lastEditedAt && mark.test(last.body.trimEnd())
      ? last.body : (yield* ownComments(cwd, url)).findLast((body) => mark.test(body.trimEnd()));
    if (!body && stateReason === "NOT_PLANNED") return { closed: "", heads: [], fell: false, rest: null };
    const invalid = new Error(`Cannot verify the accepted commits of milestone ${n}: ${url}. Check its closing comment or reopen the milestone.`);
    if (!body) return yield* Effect.fail(invalid);
    const [record, encoded] = mark.exec(body.trimEnd());
    const proof = yield* Effect.try({
      try: () => JSON.parse(Buffer.from(encoded, "base64").toString()),
      catch: () => invalid,
    });
    const { choice, heads, fell, rest, epic } = proof ?? {};
    const valid = Array.isArray(heads) && typeof fell === "boolean" && (rest === null || typeof rest === "string") &&
      (epic === null || (typeof epic === "string" && /^[0-9a-f]+$/.test(epic))) &&
      (choice === "drop" ? stateReason === "NOT_PLANNED" && heads.length === 0 && rest === null :
        choice === "merge" && stateReason === "COMPLETED" && heads.some((r) => r?.repo === "root") &&
        heads.every((r) => typeof r?.repo === "string" && /^[a-z0-9][a-z0-9_-]*$/.test(r.repo) &&
          typeof r.head === "string" && /^[0-9a-f]{40}$/.test(r.head) && (r.pair === undefined || validPublished(r.pair))) &&
        new Set(heads.map((r) => r.repo)).size === heads.length);
    if (!valid) return yield* Effect.fail(invalid);
    return { closed: body.trimEnd().replace(mark, "").trim(), record, heads, fell, rest, epic };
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
export const milestoneLinks = (cwd, issue, id, settled, final) =>
  Effect.gen(function* () {
    const milestones = yield* sequence(yield* milestonesOf(cwd, issue, id, true), issue, { settled, final });
    const done = [];
    const pairs = Object.create(null);
    const records = [];
    for (const milestone of milestones) {
      if (!final && !completed(milestone)) continue;
      const { epic, heads, record } = yield* closure(cwd, id, milestone);
      records.push([milestone.url, milestone.stateReason, record]);
      if (!completed(milestone)) continue;
      for (const { repo, pair } of heads) if (pair) pairs[repo] = pair;
      done.push(milestone.url);
      if (!epic) continue;
      for (const part of milestone.subIssues.nodes)
        if (part.viewerDidAuthor && completed(part) && heads.some(({ repo }) => part.body.trimEnd().endsWith(marker("epic", epic, repo))))
          done.push(part.url);
    }
    const proof = final ? createHash("sha256").update(JSON.stringify([records, done])).digest("hex") : "";
    return { urls: milestones.map((m) => m.url), done, pairs, proof };
  });

const reportOf = (id, milestone, { closed, fell, rest, record }, reports) => {
  const { n, title, url, stateReason } = milestone;
  const told = plain(reports.findLast((body) => new RegExp(`<!-- t3 program ${id} m${n}(?:\\.\\d+)? report -->$`).test(body.trimEnd())));
  return {
    fell, record,
    report:
      `${title}: ${stateReason === "COMPLETED" ? "merged" : "dropped"}. Its issue, whose comments hold its plan, ` +
      `what its builds came to and what its stand showed: ${url}\n\n${closed || "(closed by hand)"}` +
      (told ? `\n\n## What the owner was told of it\n\n${told}` : ""),
    before: rest ? { issue: url, rest } : null,
  };
};

// A stand needs only its predecessor's verdict. A new run recovering from GitHub also checks
// every earlier merge, including repositories untouched by a later milestone or drop.
export const settledAt = (cwd, issue, id, n) =>
  Effect.gen(function* () {
    if (!issue) return Option.getOrNull(yield* settledOf(id, n).get);
    const matches = (yield* milestonesOf(cwd, issue, id)).filter((m) => m.n === n);
    if (matches.length !== 1 || matches[0].state !== "CLOSED")
      return yield* Effect.fail(new Error(`Cannot verify the verdict of milestone ${n} on ${issue}`));
    const closed = yield* closure(cwd, id, matches[0]);
    return { fell: closed.fell };
  });

export const historyOf = (root, issue, id, milestones, projects, latestBuild, reports) =>
  Effect.gen(function* () {
    const reported = reports.flatMap((body) => new RegExp(`<!-- t3 program ${id} m(\\d+)(?:\\.\\d+)? (?:plan|report) -->$`).exec(body.trimEnd())?.[1] ?? []);
    const ordered = yield* sequence(milestones, issue, { started: Math.max(latestBuild, ...reported.map(Number)) });
    let previous = null;
    for (const milestone of ordered) {
      if (milestone.state !== "CLOSED") break;
      const closed = yield* closure(root, id, milestone);
      yield* verifyHeads(`program/${id}`, closed.heads, projects);
      previous = { milestone, closed };
    }
    return previous && reportOf(id, previous.milestone, previous.closed, reports);
  });
