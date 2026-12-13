// The lists in an epic's briefs and reports.
import { bullets } from "./shell.mjs";

// The groups of a report to the owner, each led by one sign.
export const needs = (owner) => (owner.length > 0 ? `🙋 **Needs the owner**\n\n${bullets(owner)}\n\n` : "");
export const sideText = ({ summary, files, checks }) => [
  summary,
  files.length && `Files\n${bullets(files.map((file) => `\`${file}\``))}`,
  checks.length && `Checks\n${bullets(checks)}`,
].filter(Boolean).join("\n\n");
const serves = (s) => `\`${s.provider}\` serves ${s.consumers.map((c) => `\`${c}\``).join(", ")}`;
export const seamLines = (seams) => bullets(seams.map((s) => `${serves(s)}: ${s.need}`)) || "(none)";

// The summary sees each contract once. A loop sees just its interfaces and its own client code.
export const builtSeams = (seams, repo) => seams
  .filter((s) => !repo || s.provider === repo || s.consumers.includes(repo))
  .map((s) => [
    `### ${serves(s)}\n${s.need}`,
    `Serving side in \`${s.provider}\`\n${sideText(s.sides.get(s.provider))}`,
    ...s.consumers.filter((c) => !repo || c === repo).map((c) => `Client in \`${c}\`\n${sideText(s.sides.get(c))}`),
    s.gaps.length && `What the users lacked at first, given to \`${s.provider}\` since:\n${bullets(s.gaps)}`,
    s.open.length && `Each listed consumer must request its remaining gaps from \`${s.provider}\`:\n${bullets(s.open)}`,
  ].filter(Boolean).join("\n\n"))
  .join("\n\n") || "(none: this repository shares no interface in this epic)";
