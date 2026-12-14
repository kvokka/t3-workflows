// What a reviewer finds, each finding with its weight: of a plan (lib/plan-review.mjs), and of a round of a review loop
// (review-loop.mjs). What counts as `blocking` is said in the reviewers' prompts.
import { bullets } from "./prompts.mjs";

const S = Schema;

// `blocking`: left as it is, it makes the work wrong, unsafe or impossible; `desirable`: the work holds without it.
export const Findings = S.Array(S.Struct({ weight: S.Literals(["blocking", "desirable"]), text: S.String }));
export const validFindings = ({ findings }) => findings.every((f) => f.text.trim()) || "findings must have text";
// Of the blocking findings of a plan's review those its architect does not take, each told so that the owner, who read
// neither the plan nor the code, can decide it: what is disputed, what goes wrong if the reviewer is right, why the
// architect does not take it, and what taking it would change.
const Replies = S.optional(S.Array(S.Struct({ dispute: S.String, risk: S.String, reason: S.String, cost: S.String })));
export const draftResult = (found, fields, validate = () => true) => {
  const blocking = found.findings.some((f) => f.weight === "blocking");
  return S.Struct({ ...fields, ...(blocking && { replies: Replies }) }).check(S.makeFilter((draft) => {
    if (blocking && draft.replies === undefined && found.replies === undefined &&
        !draft.question?.trim() && !draft.stop?.trim() && !draft.done)
      return "Answer this review in replies. Give [] to accept all blocking findings or explain each refusal.";
    if (draft.replies?.some(({ dispute, risk, reason, cost }) => !dispute.trim() || !risk.trim() || !reason.trim() || !cost.trim()))
      return "Each refusal in replies needs a dispute, risk, reason and cost.";
    return validate(draft);
  }));
};
export const repliesText = (replies) =>
  replies
    .map((r, i) => `### ${i + 1}. ${r.dispute}\n\n- **If the reviewer is right:** ${r.risk}\n- **Why the architect refuses:** ${r.reason}\n- **What taking it would change:** ${r.cost}`)
    .join("\n\n");
export const weighing = (findings, weight) => findings.filter((f) => f.weight === weight).map((f) => f.text);
export const findingsText = (findings) =>
  `Blocking:\n${bullets(weighing(findings, "blocking")) || "(none)"}\n\nDesirable:\n${bullets(weighing(findings, "desirable")) || "(none)"}`;
