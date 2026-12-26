// The work of a milestone that was stopped before it was merged or dropped, or of an epic of its own that `/t3 resume`
// goes on with. It is what its builds left in each repository, told to the architect of the run that goes on and to the
// build that takes it over.
import { plainKey } from "../engine/keys.mjs";
import { runLink } from "../engine/links.mjs";
import { forPerson } from "../engine/step.mjs";
import { planAnswersOf } from "../epic/schema.mjs";
import { git, hasBranch } from "../git/tree.mjs";
import { goneAfter, Kept, keptKey } from "../loop/continue.mjs";
import { handoff } from "../loop/history.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { afterRun, ancestor } from "../runs/ownership.mjs";
import { acceptanceOf, LOOP, PROGRAM, runsOf, startedRuns, starterOf } from "../runs/runs.mjs";
import { branchOf, tagOf } from "./keys.mjs";
import { recover } from "./publish.mjs";

// The stand's loops work on the build's branch. A run of the program started them under its own id,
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
      const [, parent, role] = match.exec(plainKey(key)) ?? [];
      if (role && parents.has(parent) && (yield* starterOf({ workflow: LOOP, key })) === parent) found.push({ id, repo: PLATFORM, label: role.startsWith("stand") ? "stand repair" : "end-to-end tests" });
    }
  }
  return found;
});

// The loops of one of these builds.
const loopsIn = (build) => !build.id ? Effect.succeed([]) : build.workflow === LOOP ? Effect.succeed([build]) : startedRuns(LOOP, `${build.id}/`);
// Before the uncommitted work of `builds` in the worktree `path` goes to a stash. A part of it that somebody took out there would be missing
// without a word, while the report of its loop still has it. `builds`: newest first. `current`: the state of the worktree.
export const beforeTaking = (self, path, current, builds) => Effect.gen(function* () {
  // An attempt before this one can have made the stash already.
  if ((yield* git(path, "stash", "list", "--format=%gs")).split("\n").some((line) => line.endsWith(`: left on ${current.branch}`))) return;
  const own = builds.filter((build) => branchOf(build) === current.branch);
  const loops = [...(yield* standLoops(own))]; // they come after the build
  for (const build of own) loops.push(...(yield* loopsIn(build)));
  const gone = yield* goneAfter(path, current, loops.map(({ id }) => id));
  if (!gone) return;
  const { yes, command } = yield* acceptanceOf(afterRun(gone.run), path, { left: gone.at, current });
  if (yes) return;
  const [first, ...more] = gone.paths;
  return yield* Effect.fail(forPerson(new Error(`${first}${more.length ? ` and ${more.length} more` : ""} in ${path} is gone, which the run ${gone.run} had left there without a commit. ` +
    `Put it back, then run t3 workflow resume ${self}. If the work can go on without it, first run ${command}`)));
});

// What `epics`, the runs that built it (epics, or review loops of the only repository), newest first, left in the
// repositories of `places` over `branch`, which the run that goes on starts from. That is the branches with commits it
// lacks, the stashes of what was uncommitted (`home` of places.mjs names them after the branch), and where the last
// loop of each repository stood. As a private handoff, null when they left no work, review or owner answer. A branch
// that a newer one of them holds is not named again. A stash always is: no commit says whether it was taken over.
export const leftOf = (places, branch, epics, run, step) =>
  Effect.gen(function* () {
    const found = new Map();
    const stood = new Map();
    for (const [repo, path] of Object.entries(places)) {
      const stashes = (yield* git(path, "stash", "list", "--format=%H %gs")).split("\n");
      const lines = [];
      const held = [];
      const names = [...new Set(epics.filter((r) => repo === PLATFORM || r.workflow !== LOOP).map(branchOf))];
      const tips = yield* recover(path, names);
      for (const name of names) {
        const local = (yield* hasBranch(path, name)) && (yield* git(path, "rev-parse", `refs/heads/${name}`));
        const remote = tips.get(name);
        if (remote && local && remote !== local && !(yield* ancestor(path, local, remote)) && !(yield* ancestor(path, remote, local)))
          lines.push(`  - \`${name}\` (${local}) and origin (${remote}) diverged.`);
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
          lines.push(`  - the stash \`${stash.split(" ")[0]}\`: what was not committed on \`${name}\` ` +
            "(`^1` base, `^2` index, `^3` untracked files, stash tree for tracked working files)");
      }
      if (lines.length > 0) found.set(repo, `In \`${path}\`:\n${lines.join("\n")}`);
    }
    const loops = yield* standLoops(epics);
    const planning = [];
    for (const epic of epics.filter((r) => r.id)) {
      if (epic.workflow !== LOOP) {
        const answers = Option.getOrNull(yield* planAnswersOf(epic.id).get);
        if (answers) planning.unshift(answers);
      }
      for (const loop of yield* loopsIn(epic)) {
        const repo = epic.workflow === LOOP ? PLATFORM : loop.key.split("/").at(-1);
        loops.push({ id: loop.id, repo });
      }
    }
    for (const { repo, label = repo, id } of loops) {
      const kept = Option.getOrNull(yield* T3.store.entry(keptKey(id), Kept).get);
      if (!kept || (!kept.history.length && !kept.answers.length)) continue;
      const state = stood.get(label) ?? { repo, answers: new Set(), links: [] };
      if (kept.history.length) state.report ??= handoff(kept.history, kept.summarized);
      // A continuation copies the answers. A new attempt can stop before applying them.
      for (const answer of kept.answers.toReversed()) state.answers.add(answer);
      state.links.push(runLink(id, keptKey(id), run));
      stood.set(label, state);
    }
    if (!found.size && !stood.size && !planning.length) return null;
    const work = found.size
      ? `The earlier work has no review as a whole. Owner commits are binding. The worktrees may lack these changes. ` +
        `The original work is visible with \`git log ${branch}..<commit>\` and \`git show <commit>:<file>\`.`
      : "The earlier attempt left no change in a repository.";
    for (const [label, { repo, report, answers, links }] of stood)
      found.set(repo, [
        found.get(repo),
        `#### Where the loop of \`${label}\` stood`,
        report && `<stood>\n${report}\n</stood>`,
        answers.size && `Owner answers, oldest first\n<answers>\n${[...answers].reverse().join("\n\n")}\n</answers>`,
        `Full history in T3, newest first\n${links.join("\n")}`,
      ].filter(Boolean).join("\n\n"));
    const common = `## The work already begun\n\n${work}\n\nFor missing details only, see step \`${step}\` in \`t3 workflow show ${run} --json\`. T3 cuts it after 8,000 characters.`;
    return { common, repos: Object.fromEntries(found), ...(planning.length && { planAnswers: planning.join("\n") }) };
  });
