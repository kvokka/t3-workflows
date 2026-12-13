// What GitHub holds of a program: its milestones are the sub-issues of its issue, and what became of each is in the
// comments its runs wrote there. A run that goes on with the program reads it here and not from T3, whose memory goes
// with its data. Only a program that is not on GitHub is kept in T3's store (`settledOf` of lib/program-keys.mjs).
import { ownComments, partsOf } from "./github.mjs";
import { verifyHeads } from "./program-publish.mjs";
import { settledOf } from "./program-keys.mjs";

// The words a milestone's issue is closed with (lib/program-merge.mjs), as they are read back: those of the outcome of a
// build that passed and fell on its stand (program.mjs), and what its epic left out, which comes last.
export const FAILED = "; its stand showed the task not done";
export const UNCHECKED = "not checked: ";
export const LEFT = "🧩 **Built in part.** Left for a later milestone:\n\n";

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

// Only the workflow's unedited closing comment can attest to a merge. Its marker gives
// the size of the list so a partial list cannot stand for all the repositories.
const closure = (cwd, id, milestone) =>
  Effect.gen(function* () {
    const { n, url, stateReason } = milestone;
    const mark = new RegExp(`<!-- t3 program ${id} m${n}(?:\\.\\d+)? closed (drop|\\d+) -->$`);
    const body = (yield* ownComments(cwd, url)).findLast((body) => mark.test(body.trimEnd()));
    const count = body && mark.exec(body.trimEnd())[1];
    const closed = plain(body).replaceAll("\r\n", "\n");
    if (stateReason === "NOT_PLANNED" && (!body || count === "drop")) return { closed, heads: [] };
    const [title, list] = closed.split("\n\n");
    const heads = (list ?? "").split("\n").map((line) => {
      const [, repo, head] = /^- `([a-z0-9][a-z0-9_-]*)` at ([0-9a-f]{40})$/.exec(line) ?? [];
      return { repo, head };
    });
    if (stateReason !== "COMPLETED" || title !== `Merged into \`program/${id}\`:` ||
        heads.length !== Number(count) || !heads.some((r) => r.repo === "root") ||
        heads.some((r) => !r.head) || new Set(heads.map((r) => r.repo)).size !== heads.length)
      return yield* Effect.fail(new Error(`Cannot verify the accepted commits of milestone ${n}: ${url}. Check its closing comment or reopen the milestone.`));
    return { closed, heads };
  });

const reportOf = (id, milestone, closed, reports) => {
  const { n, title, url, stateReason } = milestone;
  const told = plain(reports.findLast((body) => new RegExp(`<!-- t3 program ${id} m${n}(?:\\.\\d+)? report -->$`).test(body.trimEnd())));
  const rest = stateReason === "COMPLETED" ? closed.split(LEFT)[1] : undefined;
  return {
    fell: closed.includes(FAILED) || closed.includes(`\n${UNCHECKED}`),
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
    const { closed } = yield* closure(cwd, id, matches[0]);
    return reportOf(id, matches[0], closed, yield* ownComments(cwd, issue));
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
      const { closed, heads } = yield* closure(root, id, milestone);
      yield* verifyHeads(`program/${id}`, heads.map((r) => ({ ...r, path: paths[r.repo] })), origins);
      previous = reportOf(id, milestone, closed, reports);
    }
    return previous;
  });
