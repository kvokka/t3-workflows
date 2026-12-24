// The lists in an epic's briefs and reports.
import { bullets } from "../engine/text.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { begunFor, privateHandoff } from "../sessions/brief.mjs";

export const withProviders = (repo, seams) =>
  [repo, ...seams.filter((s) => s.consumers.includes(repo)).map((s) => s.provider)];

export const taskFor = ({ task, input }, names) =>
  [task, privateHandoff(begunFor(input.begun, names))].filter(Boolean).join("\n\n");

// Review the architect's commit and each member's starting commit. Builders need
// each other's ongoing work, except for repositories with no epic worktree.
export const neighboursOf = ({ repos, places }, { repo, working, planned }) =>
  bullets(Object.entries(repos).filter(([name]) => name !== repo).map(([name, { repository, path, base }]) => {
    const place = places[name]?.path;
    const head = name === PLATFORM ? planned : base;
    const at = planned ? ` at \`${head}\`` : place ? "" : `, read only commit \`${base}\``;
    const outside = working && name !== PLATFORM && !working.includes(name) ? ", not part of this epic" : "";
    return `\`${name}\`${repository ? ` (${repository})` : ""}: \`${place ?? path}\`${at}${outside}`;
  }));

// The groups of a report to the owner, each led by one sign.
export const needs = (owner) => (owner.length > 0 ? `🙋 **Needs the owner**\n\n${bullets(owner)}\n\n` : "");
export const sideText = ({ head, summary, files, checks, resolved = [] }) => [
  `Commit \`${head}\``,
  summary,
  files.length && `Files\n${bullets(files.map((file) => `\`${file}\``))}`,
  checks.length && `Checks\n${bullets(checks)}`,
  resolved.length && `Resolved gaps\n${bullets(resolved.map(({ gap, reason }) => `${gap}: ${reason}`))}`,
].filter(Boolean).join("\n\n");
const serves = (s) => `\`${s.provider}\` serves ${s.consumers.map((c) => `\`${c}\``).join(", ")}`;
export const seamLines = (seams) => bullets(seams.map((s) => `${serves(s)}: ${s.need}`)) || "(none)";

// Use the last client report, including when the provider replied without a second client turn.
export const gapsOf = (seams, repo) => seams.filter((s) => s.consumers.includes(repo)).flatMap((s) =>
  s.sides.get(repo).gaps.map((need, i) => ({ id: `seam-${s.number}-${i + 1}`, to: s.provider, need })));

// The summary sees each contract once. A loop sees just its interfaces and its own client code.
export const builtSeams = (seams, repo) => seams
  .filter((s) => !repo || s.provider === repo || s.consumers.includes(repo))
  .map((s) => [
    `### ${serves(s)}\n${s.need}`,
    `Serving side in \`${s.provider}\`\n${sideText(s.sides.get(s.provider))}`,
    ...s.consumers.filter((c) => !repo || c === repo).map((c) => `Client in \`${c}\`\n${sideText(s.sides.get(c))}`),
    ...s.consumers.filter((client) => !repo || repo === s.provider || repo === client)
      .flatMap((client) => gapsOf([s], client).map((g) => `${client}'s gap ${g.id}: ${g.need}`)),
  ].filter(Boolean).join("\n\n"))
  .join("\n\n") || "(none: this repository shares no interface in this epic)";
