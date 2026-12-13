// Measure the complete message, including hints, corrections and retry diagnostics.
// Only the path goes in this step's journal. Agent names can include slashes.
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { step } from "./step.mjs";

const LIMIT = 120_000;
const save = (name, text) => step(`brief-${name}`, { returns: Schema.String }, Effect.promise(async () => {
  const path = join(await mkdtemp(resolve(tmpdir(), "t3-brief-")), "input.md");
  await writeFile(path, text, { mode: 0o400, flag: "wx" });
  return path;
}));

export const attempt = (name, options) => Effect.gen(function* () {
  let { brief } = options;
  if (brief.length > LIMIT) {
    const path = yield* save(name, brief);
    brief = `Read the complete instructions and evidence in \`${path}\` before acting. Follow that brief in full.`;
  }
  return yield* T3.agent.try(name, { ...options, brief });
});

// A loop first shortens log output and links one snapshot of the rules for the wave.
// If that still does not fit, hand over the original message intact.
export const loopBriefs = () => {
  let snapshot;
  return (full, compact, rules) => Effect.gen(function* () {
    if (full.length <= LIMIT || !compact) return full;
    const shorter = compact(rules);
    if (shorter.length <= LIMIT) return shorter;
    if (!rules) return full;
    snapshot ??= yield* save("rules", rules);
    const linked = compact(`Read the system rules for this wave in full at \`${snapshot}\` before work. Follow its topic references.`);
    return linked.length <= LIMIT ? linked : full;
  });
};
