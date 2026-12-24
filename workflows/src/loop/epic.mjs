import { manualChecks } from "../epic/rules.mjs";
import { boardText } from "./board.mjs";
import { fill } from "../sessions/prompts.mjs";

export const epicPrompts = ["epic", "epic-coder", "epic-requests", "epic-answers", "epic-gaps", "epic-reviewer"];

const sharedRules = (root, head, reviewer, member = true) => {
  const source = `The root for shared rules and checks is \`${root}\` at \`${head}\`. Read missing files with \`git show\` at that commit. Never substitute a checkout's HEAD.`;
  if (reviewer) return source;
  return [
    "Give each subagent, including writer and helper, your worktree, applicable topics and relevant file paths. Copy the next line into its brief.",
    source,
    member && manualChecks(root, head),
  ].filter(Boolean).join("\n");
};

// Keep checkout instructions out of the rules snapshot shared with read-only reviewers.
export const epicOf = ({ prompts, epic, shared, rows, rules, gaps, reviewer }) => {
  if (!epic) return shared ? sharedRules(shared.root, shared.head, reviewer) : "";
  const { repo } = epic;
  const working = epic.working.filter((name) => name !== repo);
  const role = reviewer ? [prompts["epic-reviewer"]] : [
    prompts["epic-coder"],
    working.length && fill(prompts["epic-requests"], { working: working.join(", ") }),
    rows.some((q) => q.to === repo) && prompts["epic-answers"],
    gaps.length && fill(prompts["epic-gaps"], { gaps: JSON.stringify(gaps) }),
  ];
  const instructions = [
    sharedRules(epic.rulesRoot, epic.rootHead, reviewer, repo !== "root"),
    ...role,
  ].filter(Boolean).map((text) => text.trim()).join("\n\n");
  return fill(prompts.epic, { repo, instructions, rules, ...boardText(rows, repo) });
};
