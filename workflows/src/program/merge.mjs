// What becomes of a milestone's work once its stand was checked. First the owner looks at it on that stand when they
// are to see it. Then it is merged into the program's branches or dropped, and its issues are closed with what became
// of it.
import { exec, quoted } from "../engine/exec.mjs";
import { wanted } from "../engine/executions.mjs";
import { publicStep } from "../engine/links.mjs";
import { READ_RETRY, step, withAdvice } from "../engine/step.mjs";
import { bullets } from "../engine/text.mjs";
import { publishComparisons } from "../evidence/publish.mjs";
import { git, tree } from "../git/tree.mjs";
import { fitsMarker, gh, originOf } from "../github/gh.mjs";
import { close, endsWork } from "../github/issues.mjs";
import { platformFirst, pushCommit } from "../github/pulls.mjs";
import { closureMark } from "../github/record.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { ancestor, freeIn, onBranch, treeOfOwn, verifyMade, verifyTree } from "../runs/ownership.mjs";
import { forward, goingAlong, switchTo } from "../runs/worktrees.mjs";
import { answersOf, closingOf, ownerPreview } from "./keys.mjs";
import { checkMap, home, startable } from "./places.mjs";
import { publishHeads, verifyHeads } from "./publish.mjs";
import { addresses, printed, standDown, standHeads, standUp } from "./stack.mjs";
import { keepOwed, settledAt } from "./told.mjs";

const S = Schema;

// The program branch may still be local. A fast-forward candidate publishes both
// sides of the comparison when its head is pushed.
const changesOf = ({ branch, setup, stored }) => Effect.gen(function* () {
  const changes = {};
  for (const { path, repo, head } of stored.repos) {
    const base = yield* git(path, "rev-parse", `refs/heads/${branch}`);
    yield* onBranch({ project: path, worktree: setup.places[repo], branch: stored.branch, base }, head);
    const diff = yield* exec("git", ["diff", "--quiet", "--ignore-submodules=none", base, head, "--"], path);
    if (diff.code > 1) return yield* Effect.fail(new Error(diff.out));
    if (diff.code === 1) changes[repo] = base;
  }
  return changes;
});
const comparisons = ({ run: { id: run }, branch, setup, stored }, at, bases) =>
  Effect.gen(function* () {
    const diffs = [];
    // Even an unchanged platform may be a local base that hosted CI needs to fetch.
    const publish = platformFirst(stored.repos.filter((r) => r.repo === PLATFORM || bases[r.repo]));
    for (const { repo, path, head } of publish) {
      const from = bases[repo];
      const name = `gh-diff-${at}-${repo}`;
      const diff = yield* step.try(name, { returns: S.NullOr(S.String), asks: endsWork }, Effect.gen(function* () {
        // The stand can change a checkout after the diff. A dirty index still permits this exact commit.
        yield* onBranch({ project: path, worktree: setup.places[repo], branch: stored.branch, base: from ?? `refs/heads/${branch}` }, head);
        yield* pushCommit(run, path, stored.branch, head, repo === PLATFORM ? null : publish[0]);
        if (!from) return null;
        const { target } = yield* originOf(path);
        return `${yield* gh(path, "repo", "view", target, "--json", "url", "--jq", ".url")}/compare/${from}...${head}`;
      }));
      if (diff.outcome === "failed") {
        diffs.push(`- \`${repo}\`: ${publicStep(run, name, "Diff unavailable")}`);
        if (repo === PLATFORM) {
          for (const member of publish.slice(1)) diffs.push(`- \`${member.repo}\`: Skipped because the platform's preview failed.`);
          break;
        }
      } else if (from) diffs.push(`- \`${repo}\`: ${diff.value}`);
    }
    return diffs;
  });

// A retry may find a tree already merged or interrupted between switch and fast-forward.
const candidates = (places, branch, epic, merging) =>
  Effect.gen(function* () {
    const pending = [];
    const names = new Set(epic.repos.map((r) => r.repo));
    for (const name of Object.keys(places))
      if (!names.has(name)) return yield* Effect.fail(new Error(`Missing the accepted commit for ${name}`));
    for (const { repo, head, path: project } of epic.repos) {
      const path = places[repo];
      if (!path) return yield* Effect.fail(new Error(`Missing the worktree for ${repo}`));
      const common = yield* verifyTree(project, path);
      yield* verifyMade(path, branch);
      const current = yield* treeOfOwn({ worktree: path, creator: branch, common });
      const switched = merging && current.branch === branch;
      // An update of the submodules that a hook of one has cut short goes on with the merge.
      const dirty = current.dirty && !(switched && (yield* goingAlong(path)));
      if (dirty || (!switched && current.branch !== epic.branch))
        return yield* Effect.fail(withAdvice(`Expected a clean ${epic.branch} in ${path}, found ${current.branch} with ${current.dirty} uncommitted paths`, "Move your work away"));
      if (merging && !switched) yield* freeIn(project, branch, path);
      // Even an unchanged member may have a pending post-checkout hook.
      const accepted = switched && current.head === head;
      pending.push({ project, path, head, switched, accepted });
      if (accepted) continue;
      const tip = switched ? yield* git(path, "rev-parse", `refs/heads/${epic.branch}`) : current.head;
      if (tip !== head) return yield* Effect.fail(withAdvice(`${repo}: expected ${epic.branch} at ${head}, found ${tip}`, "Move that branch back"));
      yield* git(path, "merge-base", "--is-ancestor", `refs/heads/${branch}`, head);
    }
    return pending;
  });

// Revalidate the whole set after the decision and teardown, before moving any branch.
const mergeOf = (id, input, setup, branch, epic) =>
  Effect.gen(function* () {
    const pending = yield* candidates(setup.places, branch, epic, true);
    yield* checkMap(input, epic.repos.find((r) => r.repo === PLATFORM).head, setup, branch);
    for (const { project, path, head, switched, accepted } of pending) {
      // A checkout hook of the repository before can have changed this one.
      yield* verifyMade(path, branch);
      if (!switched) yield* onBranch({ project, worktree: path, branch: epic.branch, clean: true }, head);
      const seen = yield* switchTo(path, branch, switched ? branch : epic.branch, branch, head);
      // The checkout can stand on that branch already, such as by the hand of a person.
      if (switched && !accepted) yield* forward({ worktree: path, creator: branch }, head, { seen, id });
    }
    yield* standHeads(setup.places, { ...epic, branch }, branch);
    return epic.repos.length;
  });
// A milestone left out: its folders go back to the program's branch, and its own branch keeps its work. Whatever nobody committed goes to
// a stash, as the choice says, so it makes no difference here who wrote it.
const homeAll = ({ input, run, setup, branch, stored }) =>
  Effect.gen(function* () {
    // Check the entire set before shelving anything. A retry can find some trees already home.
    for (const [repo, worktree] of Object.entries(setup.places)) {
      const project = repo === PLATFORM ? input.project : setup.repos[repo];
      yield* verifyTree(project, worktree);
      yield* verifyMade(worktree, branch);
      const current = yield* tree(worktree);
      if (current.branch === branch && (!current.dirty || (yield* goingAlong(worktree)))) continue;
      const saved = stored.repos.find((r) => r.repo === repo)?.head;
      const { head } = yield* onBranch({ worktree, branch: stored.branch, base: `refs/heads/${branch}` });
      // A person can have committed what no stash can keep. The branch has that as well.
      if (saved && head !== saved && !(yield* ancestor(worktree, saved, head)))
        return yield* Effect.fail(withAdvice(`${repo}: expected ${stored.branch} at ${saved} or a later commit, found ${head}`, "Move that branch back"));
    }
    for (const place of new Set(Object.values(setup.places))) yield* home(place, branch, [stored.branch], run.id);
    return Object.keys(setup.places).length;
  });

const showed = (seen) => (seen ? `\n\nWhat its stand showed:\n${seen}` : "");

// A retry or a new run can find a publication long after the push. Check both branches inside the close.
export const closeAll = (run, project, branch, { ticket, mark, note, repos, confirmed }, merge, name = "gh-close") =>
  Effect.gen(function* () {
    const reason = merge ? "completed" : "not planned";
    const body = (members) => merge
      ? `Merged into \`${branch}\`:\n\n${bullets(members.map((r) => `\`${r.repo}\` at ${r.head}`))}\n\n${note}`
      : note;
    yield* step(name, { returns: S.String }, Effect.gen(function* () {
      if (merge) yield* verifyHeads(branch, repos);
      const said = confirmed ? ticket : yield* close(run, project, ticket, mark, body(repos), reason);
      if (merge) yield* closingOf(branch).delete;
      return said;
    }));
    for (const r of repos.filter((r) => r.issue))
      yield* step.try(`${name}-${r.repo}`, { returns: S.String }, close(run, r.path, r.issue, mark, body([r]), reason));
  });

const accessQuestion = ({ n, headline, milestone, stored, ticket, issue, branch, run }, { script }, diffs, drafts) => ({
  title: `Milestone ${n} needs your help · ${headline}`,
  kind: "work",
  decide: "Supply the missing prerequisite and retry the same commits, or stop the program?",
  why: `\`${script}\` exited 75. Milestone ${n} waits here without merging or starting another build.`,
  facts: [
    `## ${milestone.title}\n\n${publicStep(run.id, "Owner question", "Open the private instructions")}`,
    "Provide access on the host. Keep credentials out of the reply and the logs.",
    `## Commits to check again\n\n${bullets(stored.repos.map((r) => `\`${r.repo}\` at \`${r.head}\``))}`,
    `Milestone: ${ticket}`,
    `Program: ${issue}${drafts}`,
    diffs.length && `Changes over \`${branch}\`:\n${diffs.join("\n")}`,
  ],
  choices: [
    { value: "again", description: "The prerequisite is available. Retry on these commits." },
    { value: "stop", description: `End the program and keep the work on ${stored.branch}.` },
  ],
});

// The decision and handoff for a milestone that ended with a build result, from the run's context `c`: "merge" or
// "drop", and what the next milestone gets of it. A stop ends the program (`end`). `shown` is the stand the checks left
// up, `shows` what the stands showed. Exit 75 waits for the owner on the same commits. Otherwise, work that `fell` (its
// build passed and its stand did not; `blocked`: what stood in the way of checking it) is merged unasked, for the next
// milestone to have the code it repairs. When the milestone before it fell too, the agents had their turn and the owner
// decides, with "again" besides. With "again" they repair what it was (a tool of the host, a commit on the milestone's
// branch), the work is checked once more, and this is asked again as the `round` after.
export const settle = (c) =>
  Effect.gen(function* () {
    const { input, settings, id, n, m, branch, headline, issue, setup, where, milestone, ticket, stored, passed, fell, blocked, changes = [], round, shown, shows, heads, outcome, publish, status, unready, asking, end, endIfClosed } = c;
    const at = round ? `${n}-again${round}` : `${n}`; // the steps of this round
    const seen = () => shows.join("\n\n");
    // What happens to the milestone's work. The owner sees one whose build did not pass, the second in a row that fell,
    // and one that passed when they asked to see it or the branch changed after review.
    const twice = fell && n > 1 && !shown?.blocker && (yield* step(`fell-${at}`, { returns: S.Boolean, retry: READ_RETRY }, Effect.map(settledAt(input.project, issue, id, n - 1, settings.commands.identity), (last) => last?.fell === true)));
    // Without a usable map and gates neither a stand nor the next milestone can start, and the merge would fail.
    const usable = stored?.repos.length ? yield* step.try(`usable-${at}`, { returns: S.Void, retry: READ_RETRY, asks: true }, startable(c, stored.repos)) : null;
    const unfit = usable?.outcome === "failed";
    const look = stored !== null && (unfit || !!shown?.blocker || changes.length > 0 || (fell ? twice : !passed || ownerPreview(input, milestone)));
    let choice = stored && !look ? "merge" : "stop";
    let reason = "";
    // From here on the work can go to origin, for the owner to look at.
    const kept = stored?.repos.length ? ` Its work is on ${stored.branch}.` : "";
    yield* endIfClosed(`open-${at}`, `${milestone.title} is not merged.${kept}`);
    const bases = look ? yield* step(`diff-${at}`, { returns: S.Record(S.String, S.String), retry: READ_RETRY },
      changesOf(c)) : {};
    const changed = stored?.repos.filter((r) => bases[r.repo]) ?? [];
    // A failed writer or repair can leave a stand record and uncommitted work.
    const eligible = unfit ? usable : changed.length
      ? yield* step.try(`preview-${at}`, { returns: S.Void, retry: READ_RETRY, asks: true }, Effect.asVoid(
        // The owner gets a question about it, so the run doesn't pause with the advice.
        Effect.mapError(candidates(setup.places, branch, stored, false), (cause) => cause.forPerson ? cause : new Error(cause.message, { cause }))))
      : null;
    const unavailable = eligible?.outcome === "failed";
    const { stand, up, blocker } = shown ?? (eligible && !unavailable ? yield* standUp(c, stored, at) : { stand: null, up: null });
    // A build that did not pass is for the owner to judge, also without a stand. What the stand lacks then stands beside that question.
    const needsOwner = blocker && !unavailable && stored.disposition === "passed";
    if (blocker || (up && up.code !== 0)) yield* standDown(c, `${at}-before-question`);
    if (look) {
      // What the owner merges: the milestone's diff over the program's branch, and the pull requests it joins.
      const diffs = changed.length ? yield* comparisons(c, at, bases) : [];
      const drafts = yield* publish(`ask-${at}`);
      yield* status(`gh-review-${at}`, ticket, "In review");
      const details = [
        unavailable && `## Preview unavailable\n\n${eligible.reason}`,
        blocker && `## Prerequisite\n\n${blocker.tail.trim() || "The script gave no instructions."}\n\n${printed(stand, blocker.output)}`,
        up?.code === 0 && `## The stand's addresses and logins\n\nOn the T3 server, run \`cat ${quoted(up.addresses ?? addresses(stand))}\`.`,
        !shown && up?.code && !blocker && `${up.tail}\n\n${printed(stand, "stack-up")}`,
        seen(),
        bullets(stored.repos.map((r) => `${r.repo}: ${r.worktree}`)),
      ].filter(Boolean).join("\n\n");
      const answer = yield* asking(`owner-merge-${at}`, needsOwner ? accessQuestion(c, blocker, diffs, drafts) : {
        title: `Milestone ${n} ${passed ? "passed" : blocked ? "could not be checked" : "did not pass"} · ${headline}`,
        kind: "work",
        // The question names the choices it gives: a build that left no commit has no merge.
        decide:
          unfit ? "Mend the commits of this milestone and check it again, drop it, or stop the program?" :
          unavailable ? "Drop this milestone or stop the program to keep working on it?" :
          (blocker ? "Look at the milestone again once the stand has what it lacks. Otherwise: " : "") +
          (fell ? `Check milestone ${n} again once ${blocked ? "what was missing is there" : "you repaired the cause"}, ` : "") +
          (changed.length ? `${fell ? "merge" : "Merge"} ${fell ? "it" : `milestone ${n}`} into ${branch}, drop it` : "It left no changes to merge. Drop it") +
          ", or stop the program?",
        why:
          (unfit ? `no milestone can start from the commits of milestone ${n}, so the program can't take them. The question in T3 says what they lack.` : blocked
            ? `milestone ${n} could not be checked: ${blocked}, which is no fault of its work.`
            : passed && changes.length
              ? "the stand passed with commits made after review. You decide whether to take those commits."
              : passed
                ? `milestone ${n} passed, and you asked to see it.`
                : `milestone ${n} did not pass (${outcome}).`) +
          (twice ? ` The stand of milestone ${n - 1} did not hold its work either, and this one was to repair that: two in a row are yours to decide on.` : "") +
          " The program waits for your answer.",
        facts: [
          `## ${milestone.title}\n\n${stored.brief?.done ?? stored.summary ?? ""}`,
          "The closing comment on GitHub includes your reason for merging or dropping. Keep private details out.",
          unfit ? publicStep(c.run.id, `usable-${at}`, "A merge requires the goal, a usable map of the repositories, and a usable t3.json and mise.toml in each")
            : unavailable && publicStep(c.run.id, `preview-${at}`, "Preview and merge require clean worktrees at the listed commits"),
          changes.length && `## Changed since review\n\n${bullets(changes)}`,
          shows.length && `## What its stand showed\n\n${bullets(heads)}`,
          fell && !unavailable && `The cause is repaired on this machine, or by your commits on ${stored.branch}. After \`again\` the work is checked, and nothing is built anew before that.`,
          stored.rest && `## What its epic left out of the milestone\n\n${stored.rest}`,
          stored.brief?.owner.length && `## What it needs of you\n\n${bullets(stored.brief.owner)}`,
          `## Look at it yourself\n\n` +
            [
              blocker ? `\`${blocker.script}\` exited 75, since this host lacks something the stand needs. ${publicStep(c.run.id, "Owner question", "Open the private instructions")}` :
              up === null
                ? "No stand was started."
                : up.code === 0
                  ? "The stand is up until you answer. See T3 for access instructions."
                  : `The stand did not start (stack-up exited ${up.code}).`,
              diffs.length && `What merging it adds to ${branch}:\n${diffs.join("\n")}`,
              `The milestone on GitHub: ${ticket}`,
            ]
              .filter(Boolean)
              .join("\n\n"),
        ],
        folded: {
          "The summary of its build": stored.brief && stored.summary,
          // A build that ended before it worked has left nothing, and maybe no branch.
          "Where the work is":
            (stored.repos.length ? `The work, on ${stored.branch}:\n${bullets(stored.repos.map((r) => `\`${r.repo}\`: ${r.head}${r.issue ? `, ${r.issue}` : ""}`))}\n\n` : "") +
            `The program on GitHub: ${issue}${drafts}`,
        },
        choices: [
          // The owner can mend the commits themselves, and the check then takes those.
          ...(unfit ? [{ value: "again", description: `You committed on ${stored.branch} what is missing. Check the work once more.` }] : fell && !unavailable ? [{ value: "again", description: "The cause is repaired: bring the stand up and check the work once more." }] :
            blocker && !unavailable ? [{ value: "again", description: "The prerequisite is available: bring the stand up on these commits, then decide." }] : []),
          // A build that ended before it had a commit (its outcome says why) has nothing to take in.
          ...(changed.length && !unavailable ? [{ value: "merge", description: "Take it as it is. A reason goes to the next milestone's architect." }] : []),
          { value: "drop", description: "The next milestone starts without it. What nobody committed in its worktrees goes to a stash. A reason goes to its architect." },
          { value: "stop", description: `End the program. ${stored.repos.length ? "The branch keeps the work; a new run goes on with it." : "A new run plans the milestone again."}` },
        ],
      }, details);
      // A question withdrawn unanswered ends the program: merging is the owner's word. The run that plans the milestone again gets what they said.
      const said = Option.getOrNull(answer);
      if (said?.reason?.trim()) yield* step(`owner-merge-${at}/kept`, { returns: S.Void }, answersOf(branch, n).keep(`${c.run.id}/owner-merge-${at}`,
        `- the owner, asked about the work of "${milestone.title}" on ${stored.branch}, chose "${said.choice}": ${said.reason.trim()}`));
      choice = Option.isSome(answer) ? answer.value.choice : "stop";
      if (unavailable && choice !== "drop" && !(unfit && choice === "again")) choice = "stop";
      if (!changed.length && choice === "merge") choice = "stop";
      if (needsOwner && choice !== "again") choice = "stop";
      reason = (Option.isSome(answer) && answer.value.reason?.trim()) || "";
    }
    yield* standDown(c, at);
    if (choice === "merge") yield* endIfClosed(`open-merge-${at}`, `${milestone.title} is not merged.${kept}`);
    // The preview can be the first place a prerequisite is missing, including after QA delivery stopped the stand.
    if (choice === "again") return { choice, pinned: !!needsOwner };
    if (choice === "stop")
      return yield* end(`${milestone.title}: ${needsOwner ? `${blocker.script} exited 75` : outcome.replace(/\.$/, "")}. Not merged${stored?.repos.length ? `, its work is on ${stored.branch}` : ""}. ${where}`);
    const rest = stored.rest ?? null;
    const stays = stored.repos.length ? `, which stays on \`${stored.branch}\`` : "";
    let pairs, missed = [];
    if (choice === "merge" && stored.repos.some((r) => r.comparison)) {
      yield* step("comparison-trees", { returns: S.Void, retry: READ_RETRY }, Effect.asVoid(candidates(setup.places, branch, stored, false)));
      // The owner's word to merge holds without a comparison whose commit was refused: the report names its step.
      ({ published: pairs, refused: missed } = yield* publishComparisons(c.run.id, branch, stored.repos));
    }
    // A dropped branch can neither satisfy nor replace the last merge's checks: the next plan reads them there.
    // Sealing the same checks twice gives two texts. Journal it once so a lost close reply reuses the exact marker.
    const owed = choice === "merge" && c.deferred ? yield* step("keep-checks", { returns: S.Struct({ sealed: S.optional(S.String), kept: S.optional(S.Boolean) }) },
      keepOwed(settings.commands.identity, id, n, ticket, c.deferred)) : null;
    const mark = closureMark(id, m, choice, fell, stored.repos, rest, c.epic, { owed, pairs });
    if (!fitsMarker(mark))
      return yield* end(`The closing record for ${ticket} exceeds the GitHub comment limit. Shorten the remaining task or checks and replan before merging. ${where}`, "");
    // For the architect of the next milestone: the whole summary of the build.
    const report =
      `Milestone ${n}, "${milestone.title}": ${outcome.replace(/\.$/, "")}. ` +
      (choice === "merge" ? `It is merged into ${branch}.` : `The owner dropped it: ${branch} is without its work${stays}.`) +
      ` Its issue: ${ticket}` +
      (reason ? `\nThe owner said: ${reason}` : "") +
      (choice === "merge" && rest ? `\nIts epic built a part of it and left out, for a later milestone: ${rest}` : "") +
      `\n\n${stored.summary ?? ""}` +
      showed(seen());
    const word = reason ? `\n\nThe owner said: ${reason}` : "";
    if (choice === "merge") {
      yield* step(`merge-${n}`, { returns: S.Number }, Effect.andThen(wanted(c.run.id), mergeOf(c.run.id, input, setup, branch, stored)));
      const note = outcome + word + (rest ? `\n\n🧩 **Built in part.** Left for a later milestone:\n\n${rest}` : "");
      const repos = stored.repos.map(({ repo, head, issue }) => ({ repo, head, issue: issue ?? null }));
      yield* step(`publish-${n}`, { returns: S.Void }, Effect.gen(function* () {
        yield* unready();
        yield* publishHeads(c.run.id, branch, stored.repos, setup.places);
        yield* closingOf(branch).set({ n, ticket, mark, note, repos });
      }));
      yield* closeAll(c.run.id, input.project, branch, { ticket, mark, note, repos: stored.repos }, true);
    } else {
      yield* step(`home-${n}`, { returns: S.Number }, homeAll(c));
      const note = `Dropped: \`${branch}\` is without this work${stays}.\n\n${outcome}${word}`;
      yield* closeAll(c.run.id, input.project, branch, { ticket, mark, note, repos: stored.repos }, false);
    }
    return { choice, missed, report };
  });
