// Reports and reviews in the run history and the brief of each session.
import { findingsText } from "./findings.mjs";
import { bullets } from "./shell.mjs";

// What a session says the workflow failed to give it stays in the history, for the summary.
const lacked = (process) => (process?.length ? `\nThe process lacked:\n${bullets(process)}` : "");
// A question the run did not stop for stays in the history, for the reviewer and the summary.
export const coderEntry = (round, c) =>
  `### Round ${round}, coder: ${c.status}\n${c.report}` +
  (c.resolved?.length ? `\nResolved seam gaps\n${bullets(c.resolved.map((g) => `${g.id}: ${g.reason}`))}` : "") +
  (c.question ? `\nFor the owner: ${c.question}` : "") +
  lacked(c.process);
export const reviewEntry = (round, r) => `### Round ${round}, review: ${r.score}/10\n${findingsText(r.findings)}\n\n${r.review}` + lacked(r.process);
// What a session is shown of the history: the last review and the reports after it (of a red CI, or of this round's
// coder); the work before it is in git, and what is left of it in that review.
export const sinceReview = (history) =>
  history.slice(Math.max(0, history.findLastIndex((entry) => /^### Round \d+, review:/.test(entry)))).join("\n\n") ||
  "(none yet)";
