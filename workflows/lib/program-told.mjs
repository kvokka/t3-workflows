// What GitHub holds of a program: its milestones are the sub-issues of its issue, and what became of each is in the
// comments its runs wrote there. A run that goes on with the program reads it here and not from T3, whose memory goes
// with its data. Only a program that is not on GitHub is kept in T3's store (`settledOf` of lib/program-keys.mjs).
import { fitsMarker, marker, ownComments, partsOf } from "./github.mjs";
import { verifyHeads } from "./program-publish.mjs";
import { settledOf } from "./program-keys.mjs";

// The ids of the epics that say something in `bodies` (comments, oldest first), the newest first.
export const epicsIn = (bodies) => [...new Set(bodies.flatMap((body) => /<!-- t3 epic ([0-9a-f]+)/.exec(body)?.[1] ?? []))].reverse();

// The milestones of the program `id` on its `issue`: each with its number `n` and its issue.
export const milestonesOf = (cwd, issue, id) =>
  Effect.map(partsOf(cwd, issue), (parts) =>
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
export const closureMark = (id, m, choice, fell, repos, rest) => {
  const heads = choice === "merge" ? repos.map(({ repo, head }) => ({ repo, head })) : [];
  const proof = { choice, fell, heads, rest: choice === "merge" ? rest : null };
  return marker("program", id, m, "closed", Buffer.from(JSON.stringify(proof)).toString("base64"));
};

// The epic plans before its commit IDs exist. Their encoded size is fixed.
export const closureError = (waited, names, rest) => {
  const [id, m] = waited.key.split("/");
  const repos = names.map((repo) => ({ repo, head: "0".repeat(40) }));
  return fitsMarker(closureMark(id, m, "merge", false, repos, rest?.trim() || null)) ? null :
    "The milestone record exceeds the GitHub comment limit. Shorten rest or link the remaining task in the roadmap.";
};

const closure = (cwd, id, milestone) =>
  Effect.gen(function* () {
    const { n, url, stateReason } = milestone;
    const mark = new RegExp(`<!-- t3 program ${id} m${n}(?:\\.\\d+)? closed ([^\\n]*) -->$`);
    const body = (yield* ownComments(cwd, url)).findLast((body) => mark.test(body.trimEnd()));
    if (!body && stateReason === "NOT_PLANNED") return { closed: "", heads: [], fell: false, rest: null };
    const invalid = new Error(`Cannot verify the accepted commits of milestone ${n}: ${url}. Check its closing comment or reopen the milestone.`);
    if (!body) return yield* Effect.fail(invalid);
    const [, encoded] = mark.exec(body.trimEnd());
    const proof = yield* Effect.try({
      try: () => JSON.parse(Buffer.from(encoded, "base64").toString()),
      catch: () => invalid,
    });
    const { choice, heads, fell, rest } = proof ?? {};
    const valid = Array.isArray(heads) && typeof fell === "boolean" && (rest === null || typeof rest === "string") &&
      (choice === "drop" ? stateReason === "NOT_PLANNED" && heads.length === 0 && rest === null :
        choice === "merge" && stateReason === "COMPLETED" && heads.some((r) => r?.repo === "root") &&
        heads.every((r) => typeof r?.repo === "string" && /^[a-z0-9][a-z0-9_-]*$/.test(r.repo) &&
          typeof r.head === "string" && /^[0-9a-f]{40}$/.test(r.head)) &&
        new Set(heads.map((r) => r.repo)).size === heads.length);
    if (!valid) return yield* Effect.fail(invalid);
    return { closed: body.trimEnd().replace(mark, "").trim(), heads, fell, rest };
  });

const reportOf = (id, milestone, { closed, fell, rest }, reports) => {
  const { n, title, url, stateReason } = milestone;
  const told = plain(reports.findLast((body) => new RegExp(`<!-- t3 program ${id} m${n}(?:\\.\\d+)? report -->$`).test(body.trimEnd())));
  return {
    fell,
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

export const historyOf = (root, issue, id, milestones, paths, origins, latestBuild) =>
  Effect.gen(function* () {
    const reports = yield* ownComments(root, issue);
    const reported = reports.flatMap((body) => new RegExp(`<!-- t3 program ${id} m(\\d+)(?:\\.\\d+)? (?:plan|report) -->$`).exec(body.trimEnd())?.[1] ?? []);
    const ordered = milestones.toSorted((a, b) => a.n - b.n);
    if (Math.max(latestBuild, ...reported.map(Number)) > ordered.length ||
        ordered.some((m, i) => m.n !== i + 1 || (m.state !== "CLOSED" && i < ordered.length - 1)))
      return yield* Effect.fail(new Error(`Incomplete milestone history on ${issue}`));
    let previous = null;
    for (const milestone of ordered) {
      if (milestone.state !== "CLOSED") break;
      const closed = yield* closure(root, id, milestone);
      yield* verifyHeads(`program/${id}`, closed.heads.map((r) => ({ ...r, path: paths[r.repo] })), origins);
      previous = { milestone, closed };
    }
    return previous && reportOf(id, previous.milestone, previous.closed, reports);
  });
