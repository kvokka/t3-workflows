// A planning commit becomes a build's input. Keep implementation work in the diff its loop reviews.
import { ancestor, onBranch } from "../runs/ownership.mjs";
import { git } from "../engine/shell.mjs";

// Compare both sides, including the deleted side of a rename. A link or executable is not a planning document.
// A file planning may not change is the architect's to restore: the checks return what to tell it, "" when nothing.
// They fail only when they cannot run.
const checkFiles = (path, base, head, allowed) => Effect.gen(function* () {
  if (base === head) return "";
  const rows = (yield* git(path, "diff", "--raw", "-z", "--no-renames", "--ignore-submodules=none", base, head, "--")).split("\0");
  for (let i = 0; i < rows.length - 1; i += 2) {
    const file = rows[i + 1];
    const [, before, after, status] = /^:(\d+) (\d+) \S+ \S+ (\w+)$/.exec(rows[i]);
    if ([before, after].every((mode) => mode === "100644" || mode === "000000") &&
        (file === "engineering/decisions.md" || (yield* allowed(file, status)))) continue;
    return `Planning changed ${file}. Preserve the work, restore the file to ${base} and assign it to a root review-loop.`;
  }
  return "";
});

export const epicChanges = ({ path, base }, head, draft) => Effect.gen(function* () {
  if (base === head) return "";
  if (!(yield* ancestor(path, base, head)))
    return yield* Effect.fail(new Error(`Plan commit ${head} does not descend from ${base}`));
  // A root task reviews from the epic's original base, including changes recovered during planning.
  if (draft.repos.some(({ repo }) => repo === "root")) return "";
  return yield* checkFiles(path, base, head, (file) => Effect.succeed(/^engineering\/system\/(?:rules\/)?[^/]+\.md$/.test(file)));
});

// An interrupted planner's commits must pass the same check on restart, before becoming a new loop's base.
export const planningOf = (branch) => T3.store.entry(`${branch}/planning`, Schema.Record(Schema.String, Schema.String));

// A retry may be several commits past retirement. Ignore deletions inherited from the program's base.
export const retirement = (path, start, head) => git(path, "log", "-1", "--first-parent", "--no-renames",
  "--diff-filter=D", "--format=%H", "--end-of-options", `${start}..${head}`, "--", "PRD.md");

export const programChanges = ({ planning, places, roadmap, bases }, branch, prd, done) => Effect.gen(function* () {
  const heads = {};
  const refused = [];
  for (const [repo, path] of Object.entries(places)) {
    const base = planning[repo];
    if (repo === "root") {
      const { head } = yield* onBranch({ worktree: path, branch, base, clean: true });
      refused.push(yield* checkFiles(path, base, head, (file, status) => Effect.gen(function* () {
        if (file === roadmap || file === "engineering/assumptions.md") return true;
        if (!prd) return false;
        if (file === "PRD.md") {
          if (status === "D") return done;
          const retired = yield* retirement(path, bases.root, head);
          return retired && !(yield* git(path, "diff", "--name-only", `${retired}^`, head, "--", file));
        }
        // Removing an internal pointer can survive a rejected completion even after the goal is restored.
        return /^(?:AGENTS|CLAUDE|engineering\/.+)\.md$/.test(file) &&
          !!(yield* git(path, "diff", "--no-renames", "--name-only", "-GPRD\\.md", base, head, "--", `:(literal)${file}`));
      })));
      heads.root = head;
    } else {
      const head = yield* git(path, "rev-parse", `refs/heads/${branch}`);
      if (head !== base) refused.push(`Planning changed ${repo} from ${base} to ${head}. Restore its program branch and use its review-loop.`);
      heads[repo] = head;
    }
  }
  return { heads, refused: refused.filter(Boolean).join(" ") };
});
