// The work of a milestone that was stopped before it was merged or dropped (program.mjs), or of an epic of its own that
// `/t3 resume` goes on with (lib/commands-resume.mjs): what its builds left in each repository, told to the architect of
// the run that goes on and to the build that takes it over.
import { branchOf } from "./program-keys.mjs";
import { Kept, keptKey } from "./review-loop-continue.mjs";
import { sinceReview } from "./review-loop-history.mjs";
import { ancestor, recover } from "./program-publish.mjs";
import { LOOP, git, hasBranch, runsOf } from "./shell.mjs";

const SAID = 6000; // characters of a loop's last review and the reports after it

// What `epics`, the runs that built it (epics, or review loops of the root), newest first, left in the
// repositories of `places` over `branch`, which the run that goes on starts from: the branches with commits it lacks, the stashes of what was uncommitted (`home` of lib/program-places.mjs
// names them after the branch), and where the last loop of each repository stood. As the text of a task; null when
// they left neither work nor a review. A branch that a newer one of them holds is not named again. A stash always is: no commit says
// whether it was taken over.
export const leftOf = (places, branch, epics) =>
  Effect.gen(function* () {
    const found = [];
    const stood = {};
    for (const [repo, path] of Object.entries(places)) {
      const stashes = (yield* git(path, "stash", "list", "--format=%H %gs")).split("\n");
      const lines = [];
      const held = [];
      const names = [...new Set(epics.filter((r) => repo === "root" || r.workflow !== LOOP).map(branchOf))];
      const tips = yield* recover(path, names);
      for (const name of names) {
        const local = (yield* hasBranch(path, name)) && (yield* git(path, "rev-parse", `refs/heads/${name}`));
        const remote = tips.get(name);
        if (remote && local && remote !== local && !(yield* ancestor(path, local, remote)) && !(yield* ancestor(path, remote, local)))
          lines.push(`  - \`${name}\` (${local}) and origin (${remote}) diverged. Preserve both sides.`);
        for (const [ref, head] of [[name, local], [`origin/${name}`, remote]]) {
          if (!head) continue;
          const commits = yield* git(path, "rev-list", "--count", `${branch}..${head}`);
          let known = commits === "0";
          for (const newer of held) known ||= yield* ancestor(path, head, newer);
          if (!known) {
            held.push(head);
            lines.push(`  - the branch \`${ref}\`: ${commits} commits that \`${branch}\` lacks, through \`${head}\``);
          }
        }
        for (const stash of stashes.filter((s) => s.endsWith(`: left on ${name}`)))
          lines.push(`  - the stash \`${stash.split(" ")[0]}\`: what was not committed on \`${name}\``);
      }
      if (lines.length > 0) found.push(`- \`${repo}\`, in \`${path}\`:\n${lines.join("\n")}`);
    }
    for (const epic of epics.filter((r) => r.id))
      for (const loop of epic.workflow === LOOP ? [epic] : yield* runsOf({ workflow: LOOP, keyPrefix: `${epic.id}/` })) {
        const repo = epic.workflow === LOOP ? "root" : loop.key.split("/").at(-1);
        // T3's memory of a loop is of use and no more: one that is gone or that this code cannot read holds nothing back.
        const kept = yield* Effect.orElseSucceed(Effect.map(T3.store.entry(keptKey(loop.id), Kept).get, Option.getOrNull), () => null);
        if (kept?.history.length) stood[repo] ??= sinceReview(kept.history).slice(0, SAID);
      }
    const reviews = Object.entries(stood).map(([repo, said]) => `\n\n### Where the loop of \`${repo}\` stood\n\n<stood>\n${said}\n</stood>`).join("");
    if (found.length === 0)
      return reviews === "" ? null : `## The work already begun\n\nThis was begun before and stopped before it was merged. It left no change in a repository, but its loop left a report: go on from there.${reviews}`;
    return (
      `## The work already begun\n\nThis was begun before and stopped before it was merged. Its work is kept, ` +
      `and this build goes on with it: keep what holds, build what is missing or wrong, start nothing over.\n\n` +
      `${found.join("\n")}\n\n` +
      `- **Who reads it**: whoever plans this build (an epic's scouts and architect, a coder), where it lies ` +
      `(\`git log ${branch}..<branch>\`, \`git show <branch>:<file>\`, \`git show <stash>\`), since the worktree does ` +
      `not hold it yet. A plan is of what is left to do, and gives each repository named here a task that begins with ` +
      `taking the work over, also when nothing else is left there.\n` +
      `- **Who takes it over**: the first session that writes code in the repository, before anything else. It merges ` +
      `the listed commit IDs into the branch it works on in the order above, then \`git stash apply <stash>\`, unless its changes are ` +
      `there already; then it commits. It resolves the conflicts for both sides to hold. Merge nothing twice: ` +
      `\`git log\` says what is there. An epic's architect writes documents and merges nothing, except in a root that has no task: its branch holds ` +
      `only documents, and it takes those over itself.\n` +
      `- **The owner may have worked there** while it stood: a commit of theirs is their word, and is kept.\n` +
      `- It passed no review as a whole: the loop reviews it with what it adds.` +
      reviews
    );
  });
