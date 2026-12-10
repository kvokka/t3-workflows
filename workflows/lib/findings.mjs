// What a reviewer finds, each finding with its weight: of a plan (lib/plan-review.mjs), and of a round of a review loop
// (review-loop.mjs). What counts as `blocking` is said in the reviewers' prompts.
import { bullets } from "./shell.mjs";

const S = Schema;

// `blocking`: left as it is, it makes the work wrong, unsafe or impossible; `desirable`: the work holds without it.
export const findingFields = { weight: S.Literals(["blocking", "desirable"]), text: S.String };
export const weighing = (findings, weight) => findings.filter((f) => f.weight === weight).map((f) => f.text);
export const findingsText = (findings) =>
  `Blocking:\n${bullets(weighing(findings, "blocking")) || "(none)"}\n\nDesirable:\n${bullets(weighing(findings, "desirable")) || "(none)"}`;
