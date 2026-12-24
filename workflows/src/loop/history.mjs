// Reports and reviews in the run history and the brief of each session.
import { findingsText } from "../sessions/findings.mjs";
import { bullets } from "../sessions/prompts.mjs";

// What a session says the workflow failed to give it stays in the history, for the summary.
const lacked = (process) => (process?.length ? `\nThe process lacked:\n${bullets(process)}` : "");
// A question the run did not stop for stays in the history, for the reviewer and the summary.
export const coderEntry = (round, c) =>
  `### Round ${round}, coder: ${c.status}\n${c.report}` +
  (c.resolved?.length ? `\nResolved seam gaps\n${bullets(c.resolved.map((g) => `${g.id}: ${g.reason}`))}` : "") +
  (c.question ? `\nFor the owner: ${c.question}` : "") +
  lacked(c.process);
export const reviewEntry = (round, r) => `### Round ${round}, review: ${r.score}/10\n${findingsText(r.findings)}\n\n${r.review}` + lacked(r.process);
export const lastReview = (history) => history.findLastIndex((entry) => /^### Round \d+, review:/.test(entry));

// The coder needs the last handoff. The reviewer checks every new report against the evidence.
// Keep the last review verbatim even if a previous summary already covered its round.
export const handoff = (history, summarized, reviewer = false) => {
  const review = lastReview(history);
  const through = summarized?.through ?? 0;
  const start = Math.max(review + 1, reviewer ? through : history.length - 1);
  return [
    review < through && summarized?.text,
    history[review],
    ...history.slice(start),
  ].filter(Boolean).join("\n\n") || "(none yet)";
};
