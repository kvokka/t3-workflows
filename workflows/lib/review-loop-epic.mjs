import { manualChecks } from "./epic-rules.mjs";
import { boardText } from "./requests.mjs";
import { fill } from "./shell.mjs";

export const epicPrompts = ["epic", "epic-coder", "epic-requests", "epic-answers", "epic-gaps", "epic-reviewer"];

const sharedChecks = (root, head, reviewer) => reviewer
  ? `The root for shared checks is \`${root}\` at \`${head}\`.`
  : manualChecks(root, head);

// Keep checkout instructions out of the rules snapshot shared with read-only reviewers.
export const epicOf = ({ prompts, epic, shared, rows, rules, gaps, reviewer }) => {
  if (!epic) return shared ? sharedChecks(shared.root, shared.head, reviewer) : "";
  const { repo } = epic;
  const working = epic.working.filter((name) => name !== repo);
  const role = reviewer ? [prompts["epic-reviewer"]] : [
    prompts["epic-coder"],
    working.length && fill(prompts["epic-requests"], { working: working.join(", ") }),
    rows.some((q) => q.to === repo) && prompts["epic-answers"],
    gaps.length && fill(prompts["epic-gaps"], { gaps: JSON.stringify(gaps) }),
  ];
  const instructions = [
    repo !== "root" && sharedChecks(epic.rulesRoot, epic.rootHead, reviewer),
    ...role,
  ].filter(Boolean).map((text) => text.trim()).join("\n\n");
  return fill(prompts.epic, { repo, instructions, rules, ...boardText(rows, repo) });
};
