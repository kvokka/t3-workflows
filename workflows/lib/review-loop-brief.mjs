// Budget the complete message, including hints and a retry's diagnostics. Keep the file contents
// out of the journal. Each path names exactly the input of this run, even if the root changes.
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { step } from "./step.mjs";

const LIMIT = 120_000;
export const briefs = (logs) => {
  const save = (name, text) => step(`brief-${name}`, { returns: Schema.String }, Effect.promise(async () => {
    await mkdir(logs, { recursive: true });
    const path = join(await mkdtemp(join(logs, `${name}-`)), "input.md");
    await writeFile(path, text, { mode: 0o400 });
    return path;
  }));
  // Sessions in one loop share the same selection of system rules.
  let snapshot;
  return (name, full, compact, rules) => Effect.gen(function* () {
    if (full.length <= LIMIT) return full;
    if (compact) {
      let brief = compact(rules);
      if (brief.length <= LIMIT) return brief;
      if (rules) {
        snapshot ??= yield* save("rules", rules);
        const read = `Read the system rules for this wave in full at \`${snapshot}\` before work. Follow its topic references.`;
        brief = compact(read);
        if (brief.length <= LIMIT) return brief;
      }
    }
    // If the mandatory input alone exceeds a message, hand it over intact.
    return `Read the complete instructions and evidence in \`${yield* save(name, full)}\` before acting. Follow that brief in full.`;
  });
};
