// Measure the complete message, including hints, corrections and retry diagnostics.
// Only the path goes in this step's journal. Agent names can include slashes.
import { inputFile } from "../engine/files.mjs";
import { confirmStop } from "../runs/runs.mjs";
import { READ_RETRY, step } from "../engine/step.mjs";

const LIMIT = 120_000;
const save = (runId, name, text) => step(`brief-${name}`, { returns: Schema.String }, inputFile(runId, text));

export const attempt = (runId, name, { writes, ...options }) => Effect.gen(function* () {
  let { brief } = options;
  if (brief.length > LIMIT) {
    const path = yield* save(runId, name, brief);
    brief = `Read the complete instructions and evidence in \`${path}\` before acting. Follow that brief in full.`;
  }
  const result = yield* T3.agent.try(name, { ...options, brief });
  // An accepted result ends the turn even with background work left in its thread.
  if (writes && result.outcome === "done")
    yield* step(`${name}/idle`, { returns: Schema.Void, retry: READ_RETRY }, confirmStop(result.thread?.threadId));
  return result;
});

// A loop first shortens log output and links one snapshot of the rules for the wave.
// If that still does not fit, hand over the original message intact.
export const loopBriefs = (runId) => {
  let snapshot;
  return (full, compact, rules) => Effect.gen(function* () {
    if (full.length <= LIMIT || !compact) return full;
    const shorter = compact(rules);
    if (shorter.length <= LIMIT) return shorter;
    if (!rules) return full;
    snapshot ??= yield* save(runId, "rules", rules);
    const linked = compact(`Read the system rules for this wave in full at \`${snapshot}\` before work. Follow its topic references.`);
    return linked.length <= LIMIT ? linked : full;
  });
};

// What a session that commits writes in each message: what it did, and the run and the issue it was done for.
export const commitsOf = (workflow, run, issue) =>
  "Each commit message has a subject in the project's convention and a body that sums up what the commit did and why. " +
  `It ends with these trailers, as they are:\n\n${issue ? `Refs: ${issue}\n` : ""}T3-Run: ${workflow} ${run}`;

// Planners need the full handoff. Each build takes only the repositories it works with.
export const begunFor = (begun, names) => {
  if (!begun) return "";
  const { common, repos } = begun;
  const parts = [common];
  for (const name of new Set(names ?? Object.keys(repos)))
    if (Object.hasOwn(repos, name)) parts.push(`### \`${name}\`\n${repos[name]}`);
  return parts.filter(Boolean).join("\n\n");
};

export const privateHandoff = (text) => text
  ? "Private handoff. Relevant owner decisions still hold. Keep this text out of commits, questions and public reports." +
    `\n\n<handoff>\n${text}\n</handoff>`
  : "";

// The first seam writer or the repository's build coder may need to recover earlier work.
export const takeOver =
  "Before new work, check which changes listed for this repository are missing. Merge only missing commits " +
  "by ID in the order listed, then use `git stash apply --index <stash>` only for changes still missing. " +
  "Check staged, unstaged and untracked work separately. " +
  "Resolve conflicts preserving both sides and the owner's edits, then commit the result.";
