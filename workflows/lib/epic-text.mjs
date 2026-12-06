// How an epic writes lists for the owner and its sessions: numbered and plain, the owner's part of a report, the seams.

export const numbered = (lines) => lines.map((line, i) => `${i + 1}. ${line}`).join("\n");
// A criterion carries its own number, the one of the root's document of criteria: the run gives it no other.
export const listed = (lines) => lines.map((line) => `- ${line}`).join("\n");
// The groups of a report to the owner, each led by one sign.
export const needs = (owner) => (owner.length > 0 ? `🙋 **Needs the owner**\n\n${listed(owner)}\n\n` : "");
export const seamLines = (seams) =>
  seams.map((s) => `- \`${s.provider}\` serves ${s.consumers.map((c) => `\`${c}\``).join(", ")}: ${s.need}`).join("\n") || "(none)";
