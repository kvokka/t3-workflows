// A planning commit becomes a build's input. Keep implementation work in the diff its loop reviews.
import { tryPromise } from "../engine/step.mjs";
import { git } from "../git/tree.mjs";
import { goalStands, PRD, ROADMAP } from "../project/goal.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { ancestor, asRecorded } from "../runs/ownership.mjs";

// A document of planning: what the repositories share, by the layout of Engineering Principles.
const DOCUMENT = /^(?:engineering\/.+|GLOSSARY|COMPONENTS)\.md$/;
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
        (DOCUMENT.test(file) || (yield* allowed(file, status)))) continue;
    return `Planning changed ${file}. Preserve the work, restore the file to ${base} and assign it to a review loop of the platform.`;
  }
  return "";
});

export const epicChanges = ({ path, base }, head, draft) => Effect.gen(function* () {
  if (base === head) return "";
  if (!(yield* ancestor(path, base, head)))
    return yield* Effect.fail(new Error(`Plan commit ${head} does not descend from ${base}`));
  // A task of the platform reviews from the epic's original base, including changes recovered during planning.
  if (draft.repos.some(({ repo }) => repo === PLATFORM)) return "";
  return yield* checkFiles(path, base, head, () => Effect.succeed(false));
});

// An interrupted planner's commits must pass the same check on restart, before becoming a new loop's base.
export const planningOf = (branch) => T3.store.entry(`${branch}/planning`, Schema.Record(Schema.String, Schema.String));

// A retry may be several commits past retirement. Ignore deletions inherited from the program's base.
export const retirement = (path, start, head) => git(path, "log", "-1", "--first-parent", "--no-renames",
  "--diff-filter=D", "--format=%H", "--end-of-options", `${start}..${head}`, "--", PRD);

// The last session left uncommitted paths in `path`, whoever made them. A person can have taken one away since (`now`). No check of
// a commit would tell the architect of them.
export const unfinished = (path, left, now, advice = "Commit what belongs to the plan and take the rest out") =>
  left.dirty ? `Your last session left ${left.dirty} uncommitted paths in ${path}, and ${now.dirty} of them are there now. ${advice}.` : "";

export const astray = (path, now, branch) => now.branch === branch ? "" : `Your last session left ${path} on ${now.branch}. Switch it back to ${branch}.`;

// `left`: the worktree of the platform as the architect left it, with the commits of the others beside it. What came after that is
// of somebody else, whom the run `id` waits for.
export const programChanges = ({ planning, places, bases, goalFile }, branch, left, prd, done, id) => Effect.gen(function* () {
  const heads = {};
  const refused = [];
  for (const [repo, path] of Object.entries(places)) {
    const base = planning[repo];
    if (repo === PLATFORM) {
      const now = yield* asRecorded(id, { worktree: path, branch }, left);
      const { head } = now;
      refused.push(unfinished(path, left, now), astray(path, now, branch));
      if (head !== base && !(yield* ancestor(path, base, head))) {
        refused.push(`HEAD ${head} in ${path} does not descend from ${base}. Go back to a commit that does.`);
        heads[PLATFORM] = head;
        continue;
      }
      refused.push(yield* checkFiles(path, base, head, (file, status) => Effect.gen(function* () {
        if (file === ROADMAP) return true;
        // Nobody can plan without the text of the goal, so whoever finds it gone puts back the one of the start. An owner can have changed that of a PRD before it retired.
        const same = (from) => Effect.map(git(path, "diff", "--name-only", from, head, "--", file), (changed) => !changed);
        const lost = file === goalFile && !(yield* tryPromise(() => goalStands(path, file, base))) && (file !== PRD || !!(yield* git(path, "ls-tree", base, "--", file)));
        if (lost && (yield* same(bases[PLATFORM]))) return true;
        if (!prd) return false;
        if (file === PRD) {
          if (status === "D") return done;
          const retired = yield* retirement(path, bases[PLATFORM], head);
          return retired && (yield* same(`${retired}^`));
        }
        // Removing an internal pointer can survive a rejected completion even after the goal is restored.
        return ["AGENTS.md", "CLAUDE.md"].includes(file) &&
          !!(yield* git(path, "diff", "--no-renames", "--name-only", "-GPRD\\.md", base, head, "--", `:(literal)${file}`));
      })));
      heads[PLATFORM] = head;
    } else {
      const seen = left.beside?.[path];
      if (seen) {
        const now = yield* asRecorded(id, { worktree: path, creator: branch }, seen);
        refused.push(unfinished(path, seen, now, "Take them out"), astray(path, now, branch));
      }
      const head = yield* git(path, "rev-parse", `refs/heads/${branch}`);
      if (head !== base) refused.push(`Planning changed ${repo} from ${base} to ${head}. Restore its program branch and use its review-loop.`);
      heads[repo] = head;
    }
  }
  return { heads, refused: refused.filter(Boolean).join(" ") };
});
