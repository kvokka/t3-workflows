// The history of review-loop.mjs: its entries for the reports and reviews of the rounds, what a session is shown of it,
// and what follows a review that does not pass.
import { findingsText } from "./findings.mjs";
import { bullets } from "./shell.mjs";

// The score stalls when the best of the last PATIENCE reviews of this run is under the best before them plus MIN_GAIN:
// a score that wobbles at one level (8.7, 8.9, 8.8) is no progress.
export const PATIENCE = 3;
export const MIN_GAIN = 0.3;
// `since`: the reviews up to it are only the measure; the last PATIENCE must all come after it.
export const stalled = (scores, since) =>
  scores.length - since >= PATIENCE &&
  scores.length > PATIENCE &&
  Math.max(...scores.slice(-PATIENCE)) < Math.max(...scores.slice(0, -PATIENCE)) + MIN_GAIN;
// What follows a review that does not pass, by what is `left` that affects the work, whether its round is the `last` and
// whether the score `stalls`: the work taken as it is, the owner asked, or a round more, where one is left.
export const afterReview = (left, last, stalls) => (left.length === 0 && (last || stalls) ? "take" : stalls && !last ? "ask" : "more");

// What a session says the workflow failed to give it stays in the history, for the summary.
const lacked = (process) => (process?.length ? `\nThe process lacked:\n${bullets(process)}` : "");
// A question the run did not stop for stays in the history, for the reviewer and the summary.
export const coderEntry = (round, c) =>
  `### Round ${round}, coder: ${c.status}\n${c.report}` +
  (c.question && c.status !== "blocked" ? `\nFor the owner: ${c.question}` : "") +
  lacked(c.process);
export const deadCoderEntry = (round, reason) => `### Round ${round}, coder: the session ended without a report (${reason})`;
export const reviewEntry = (round, r) => `### Round ${round}, review: ${r.score}/10\n${findingsText(r.findings)}\n\n${r.review}` + lacked(r.process);
// What a session is shown of the history: the last review and the reports after it (of a red CI, or of this round's
// coder); the work before it is in git, and what is left of it in that review.
export const sinceReview = (history) =>
  history.slice(Math.max(0, history.findLastIndex((entry) => /^### Round \d+, review:/.test(entry)))).join("\n\n") ||
  "(none yet)";
