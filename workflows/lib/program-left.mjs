// The work of a milestone that was stopped before it was merged or dropped (program.mjs), or of an epic of its own that
// `/t3 resume` goes on with (lib/commands-resume.mjs): what its builds left in each repository, told to the architect of
// the run that goes on and to the build that takes it over.
import { PROGRAM, branchOf, tagOf } from "./program-keys.mjs";
import { Kept, keptKey } from "./review-loop-continue.mjs";
import { sinceReview } from "./review-loop-history.mjs";
import { ancestor, recover } from "./program-publish.mjs";
import { LOOP, git, hasBranch, runLink, runsOf } from "./shell.mjs";

// Bound the earlier context while keeping the latest report and each decision intact.
const latest = (history) => {
  const text = sinceReview(history);
  const last = history.at(-1);
  return text.length - last.length > 6000 ? `${text.slice(0, 6000)}\n[Earlier context shortened]\n${last}` : text;
};

// The stand's loops work on the build's branch. Their keys belong to the program run,
// while their tags identify the milestone attempt and are shared across programs.
const standLoops = (builds) => Effect.gen(function* () {
  const attempts = builds.filter((r) => r.id && r.key);
  if (!attempts.length) return [];
  const [program] = attempts[0].key.split("/");
  const parents = new Set((yield* runsOf({ workflow: PROGRAM, tag: tagOf(program) })).map((r) => r.id));
  if (!parents.size) return [];
  const found = [];
  for (const tag of new Set(attempts.map((r) => r.key.split("/")[1]))) {
    const n = tag.slice(1).split(".")[0];
    const match = new RegExp(`^([^/]+)/(e2e-write-${n}|(?:e2e|stand)-fix-${n}-\\d+)$`);
    for (const { id, key } of yield* runsOf({ workflow: LOOP, tag })) {
      const [, parent, role] = match.exec(key) ?? [];
      if (role && parents.has(parent)) found.push({ id, repo: role.startsWith("stand") ? "stand repair in root" : "E2E in root" });
    }
  }
  return found;
});

// What `epics`, the runs that built it (epics, or review loops of the root), newest first, left in the
// repositories of `places` over `branch`, which the run that goes on starts from: the branches with commits it lacks, the stashes of what was uncommitted (`home` of lib/program-places.mjs
// names them after the branch), and where the last loop of each repository stood. As a private handoff, null when
// they left neither work nor a review. A branch that a newer one of them holds is not named again. A stash always is: no commit says
// whether it was taken over.
export const leftOf = (places, branch, epics) =>
  Effect.gen(function* () {
    const found = [];
    const stood = new Map();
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
    const loops = yield* standLoops(epics);
    for (const epic of epics.filter((r) => r.id))
      for (const loop of epic.workflow === LOOP ? [epic] : yield* runsOf({ workflow: LOOP, keyPrefix: `${epic.id}/` })) {
        const repo = epic.workflow === LOOP ? "root" : loop.key.split("/").at(-1);
        loops.push({ id: loop.id, repo });
      }
    for (const { repo, id } of loops) {
      const kept = Option.getOrNull(yield* T3.store.entry(keptKey(id), Kept).get);
      if (!kept || (!kept.history.length && !kept.answers.length)) continue;
      const state = stood.get(repo) ?? { answers: new Set(), links: [] };
      if (kept.history.length) state.report ??= latest(kept.history);
      // A continuation copies the answers. A new attempt can stop before applying them.
      for (const answer of kept.answers.toReversed()) state.answers.add(answer);
      state.links.push(runLink(id, keptKey(id)));
      stood.set(repo, state);
    }
    const reviews = [...stood].map(([repo, { report, answers, links }]) => [
      `\n\n### Where the loop of \`${repo}\` stood`,
      "Private handoff. Apply relevant owner decisions. Keep this text out of commits, questions and public reports.",
      report && `<stood>\n${report}\n</stood>`,
      answers.size && `Owner answers, oldest first\n<answers>\n${[...answers].reverse().join("\n\n")}\n</answers>`,
      `Full history in T3, newest first\n${links.join("\n")}`,
    ].filter(Boolean).join("\n\n")).join("");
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
