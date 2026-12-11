// What a reviewer finds, each finding with its weight: of a plan (lib/plan-review.mjs), and of a round of a review loop
// (review-loop.mjs). What counts as `blocking` is said in the reviewers' prompts.
import { bullets } from "./shell.mjs";

const S = Schema;

// `blocking`: left as it is, it makes the work wrong, unsafe or impossible; `desirable`: the work holds without it.
export const findingFields = { weight: S.Literals(["blocking", "desirable"]), text: S.String };
// Of the blocking findings of a plan's review those its architect does not take, each told so that the owner, who read
// neither the plan nor the code, can decide it: what is disputed, what goes wrong if the reviewer is right, why the
// architect does not take it, and what taking it would change.
export const Replies = S.optional(S.Array(S.Struct({ dispute: S.String, risk: S.String, reason: S.String, cost: S.String })));
export const repliesText = (replies) =>
  replies
    .map((r, i) => `### ${i + 1}. ${r.dispute}\n\n- **If the reviewer is right:** ${r.risk}\n- **Why the architect refuses:** ${r.reason}\n- **What taking it would change:** ${r.cost}`)
    .join("\n\n");
export const weighing = (findings, weight) => findings.filter((f) => f.weight === weight).map((f) => f.text);
export const findingsText = (findings) =>
  `Blocking:\n${bullets(weighing(findings, "blocking")) || "(none)"}\n\nDesirable:\n${bullets(weighing(findings, "desirable")) || "(none)"}`;
// What follows a round of a review loop that does not pass, by what is `left` that affects the work, whether its round is the `last` and
// whether the score `stalls`: the work taken as it is, the owner asked, or a round more, where one is left.
export const afterReview = (left, last, stalls) => (left.length === 0 && (last || stalls) ? "take" : stalls && !last ? "ask" : "more");
