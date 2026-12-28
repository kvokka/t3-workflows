// What a loop of an epic is told beside its task: its neighbours' requests and the seam gaps it has to settle.
import { fill } from "../engine/text.mjs";
import { boardText } from "./board.mjs";

export const epicPrompts = ["epic", "epic-coder", "epic-requests", "epic-answers", "epic-gaps", "epic-reviewer"];

export const epicOf = ({ prompts, epic, rows, gaps, reviewer }) => {
  if (!epic) return "";
  const { repo } = epic;
  const working = epic.working.filter((name) => name !== repo);
  const role = reviewer ? [prompts["epic-reviewer"]] : [
    prompts["epic-coder"],
    working.length && fill(prompts["epic-requests"], { working: working.join(", ") }),
    rows.some((q) => q.to === repo) && prompts["epic-answers"],
    gaps.length && fill(prompts["epic-gaps"], { gaps: JSON.stringify(gaps) }),
  ];
  const instructions = role.filter(Boolean).map((text) => text.trim()).join("\n\n");
  return fill(prompts.epic, { repo, platform: epic.platform, instructions, ...boardText(rows, repo) });
};
