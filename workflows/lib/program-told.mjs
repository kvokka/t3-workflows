// What GitHub holds of a program: its milestones are the sub-issues of its issue, and what became of each is in the
// comments its runs wrote there. A run that goes on with the program reads it here and not from T3, whose memory goes
// with its data. Only a program that is not on GitHub is kept in T3's store (`settledOf` of lib/program-keys.mjs).
import { ownComments, partsOf } from "./github.mjs";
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
      const n = new RegExp(`<!-- t3 program ${id} m(\\d+) -->`).exec(part.body)?.[1];
      return n ? [{ ...part, n: Number(n) }] : [];
    }),
  );

// What a comment says to a reader: without its marker and the tables folded under a report.
const plain = (body = "") => body.split("\n<details")[0].replace(/<!-- t3 [^>]*-->/g, "").trim();

// How milestone `n` was settled, as `settledOf` holds it; null when it is not. A closed issue is a settled milestone,
// also one the owner closed by hand.
export const settledAt = (cwd, issue, id, n) =>
  Effect.gen(function* () {
    if (!issue) return Option.getOrNull(yield* settledOf(id, n).get);
    const milestone = (yield* milestonesOf(cwd, issue, id)).find((m) => m.n === n);
    if (milestone?.state !== "CLOSED") return null;
    const last = (bodies, what) => plain(bodies.findLast((body) => new RegExp(`<!-- t3 program ${id} m${n}(\\.\\d+)? ${what} -->`).test(body)));
    const closed = last(yield* ownComments(cwd, milestone.url), "closed");
    const told = last(yield* ownComments(cwd, issue), "report");
    const rest = milestone.stateReason === "COMPLETED" ? closed.split(LEFT)[1] : undefined;
    return {
      fell: closed.includes(FAILED) || closed.includes(`\n${UNCHECKED}`),
      report:
        `${milestone.title}: ${milestone.stateReason === "COMPLETED" ? "merged" : "dropped"}. Its issue, whose comments hold its plan, ` +
        `what its builds came to and what its stand showed: ${milestone.url}\n\n${closed || "(closed by hand)"}` +
        (told ? `\n\n## What the owner was told of it\n\n${told}` : ""),
      before: rest ? { issue: milestone.url, rest } : null,
    };
  });
