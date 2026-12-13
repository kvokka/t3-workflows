// What becomes of a milestone's work (program.mjs) once its stand was checked (lib/program-stand.mjs): the owner's look
// at it on that stand when they are to see it, then its merge into the program's branches or its drop, and its issues
// closed with what became of it.
import { settledOf } from "./program-keys.mjs";
import { closureMark, settledAt } from "./program-told.mjs";
import { doorsOf, printed, standDown, standHeads, standUp } from "./program-stack.mjs";
import { publishHeads, verifyHeads } from "./program-publish.mjs";
import { checkMap, home } from "./program-places.mjs";
import { close, fitsMarker, gh } from "./github.mjs";
import { bullets, exec, git, publicStep } from "./shell.mjs";
import { READ_RETRY, step } from "./step.mjs";

const S = Schema;

// The program branch may still be local. A fast-forward candidate publishes both
// sides of the comparison when its head is pushed.
const changesOf = (branch, repos) => Effect.gen(function* () {
  const changes = {};
  for (const { path, repo, head } of repos) {
    const base = yield* git(path, "rev-parse", `refs/heads/${branch}`);
    const diff = yield* exec("git", ["diff", "--quiet", base, head, "--"], path);
    if (diff.code > 1) return yield* Effect.fail(new Error(diff.out));
    if (diff.code === 1) changes[repo] = base;
  }
  return changes;
});
const compare = (path, from, to, head) =>
  Effect.gen(function* () {
    yield* git(path, "merge-base", "--is-ancestor", from, head);
    yield* git(path, "push", "--no-follow-tags", "origin", `${head}:refs/heads/${to}`);
    return `${yield* gh(path, "repo", "view", "--json", "url", "--jq", ".url")}/compare/${from}...${head}`;
  });

// A milestone joins the program's branch, which only ever moves forward: its build started from it. What joins is the
// commit the build ended on, not its branch, which may have moved since the owner was shown it.
const mergeOf = (root, setup, branch, epic) =>
  Effect.gen(function* () {
    const candidate = epic.repos.find((r) => r.repo === "root");
    if (candidate) yield* checkMap(root, candidate.head, setup);
    for (const { repo, head } of epic.repos) {
      yield* home(setup.places[repo], branch, [epic.branch]);
      yield* git(setup.places[repo], "merge", "--no-overwrite-ignore", "--ff-only", head);
    }
    return epic.repos.length;
  });
// A milestone left out: its folders go back to the program's branch, and its own branch keeps its work.
const homeAll = (setup, branch, build) =>
  Effect.gen(function* () {
    for (const place of new Set(Object.values(setup.places))) yield* home(place, branch, [build]);
    return Object.keys(setup.places).length;
  });

export const showed = (seen) => (seen ? `\n\nWhat its stand showed:\n${seen}` : "");

const accessQuestion = ({ n, headline, milestone, stored, ticket, issue, branch }, { script, output, tail }, stand, diffs, drafts) => ({
  title: `Milestone ${n} needs your help · ${headline}`,
  kind: "work",
  decide: "Supply the missing prerequisite and retry the same commits, or stop the program?",
  why: `\`${script}\` exited 75. Milestone ${n} waits here without merging or starting another build.`,
  facts: [
    `## ${milestone.title}\n\n${tail.trim() || "The script gave no instructions. Check its log on the server."}\n\n${printed(stand, output)}`,
    "Provide access on the host. Keep credentials out of the reply and the logs.",
    `## Commits to check again\n\n${bullets(stored.repos.map((r) => `\`${r.repo}\` at \`${r.head}\` in \`${r.worktree}\``))}`,
    ticket && `Milestone: ${ticket}`,
    issue && `Program: ${issue}${drafts}`,
    diffs.length && `Changes over \`${branch}\`:\n${diffs.join("\n")}`,
  ],
  choices: [
    { value: "again", description: "The prerequisite is available. Retry on these commits." },
    { value: "stop", description: `End the program and keep the work on ${stored.branch}.` },
  ],
});

// `{ choice, report, before }` of a milestone's build that ended with a result, from the run's context `c`: "merge" or
// "drop", and what the next milestone gets of it; a stop ends the program (`end`). `shown` is the stand
// the checks left up (lib/program-stand.mjs), `shows` what the stands showed. Exit 75 waits for the owner on the
// same commits. Otherwise, work that `fell` (its build passed and its
// stand did not; `blocked`: what stood in the way of checking it) is merged unasked, for the next milestone to have
// the code it repairs. When the milestone before it fell too, the agents had their turn and the owner decides, with
// "again" besides: they repair what it was (a tool of the host, a commit on the milestone's branch), the work is
// checked once more, and this is asked again as the `round` after.
export const settle = (c) =>
  Effect.gen(function* () {
    const { input, id, n, m, branch, headline, issue, setup, where, milestone, ticket, stored, passed, fell, blocked, changes = [], round, shown, shows, heads, outcome, publish, status, asking, end } = c;
    const at = round ? `${n}-again${round}` : `${n}`; // the steps of this round
    const seen = () => shows.join("\n\n");
    // What happens to the milestone's work. The owner sees one whose build did not pass, the second in a row that fell,
    // and one that passed when they asked to see it or the branch changed after review.
    const twice = fell && n > 1 && !shown?.blocker && (yield* step(`fell-${at}`, { returns: S.Boolean, retry: READ_RETRY }, Effect.map(settledAt(input.root, issue, id, n - 1), (last) => last?.fell === true)));
    const look = stored !== null && (!!shown?.blocker || changes.length > 0 || (fell ? twice : !passed || (input.autoMerge === false && milestone.review !== false)));
    let choice = stored && !look ? "merge" : "stop";
    let reason = "";
    const bases = look ? yield* step(`diff-${at}`, { returns: S.Record(S.String, S.String), retry: READ_RETRY },
      changesOf(branch, stored.repos)) : {};
    const changed = stored?.repos.filter((r) => bases[r.repo]) ?? [];
    // The owner tries the work on its stand instead of reading its code: the one the checks left up, else one brought up now.
    const preview = !shown && changed.length
      ? yield* step.try(`preview-${at}`, { returns: S.Void, retry: READ_RETRY }, Effect.asVoid(standHeads(setup.places, stored, false)))
      : null;
    const unavailable = preview?.outcome === "failed";
    const { stand, up, blocker } = shown ?? (preview && !unavailable ? yield* standUp(c, stored, at) : { stand: null, up: null });
    const needsOwner = blocker && stored.disposition === "passed";
    if (needsOwner || (up && up.code !== 0)) yield* standDown(c, `${at}-before-question`);
    if (look) {
      // What the owner merges: the milestone's diff over the program's branch, and the pull requests it joins.
      const diffs = [];
      if (issue)
        for (const r of changed) {
          const shown = yield* step.try(`gh-diff-${at}-${r.repo}`, { returns: S.String }, compare(r.path, bases[r.repo], stored.branch, r.head));
          diffs.push(`- \`${r.repo}\`: ${shown.outcome === "done" ? shown.value : publicStep(c.run.id, `gh-diff-${at}-${r.repo}`, "Diff unavailable")}`);
        }
      const drafts = yield* publish(`ask-${at}`);
      yield* status(`gh-review-${at}`, ticket, "In review");
      // The addresses and the logins of the stand, for the owner to try it: in T3 only, never on GitHub.
      const doors = !needsOwner && up?.code === 0 ? (yield* step(`doors-${at}`, { returns: S.String }, doorsOf(stand))).trim() : "";
      const answer = yield* asking(`owner-merge-${at}`, needsOwner ? accessQuestion(c, blocker, stand, diffs, drafts) : {
        title: `Milestone ${n} ${passed ? "passed" : blocked ? "could not be checked" : "did not pass"} · ${headline}`,
        kind: "work",
        // The question names the choices it gives: a build that left no commit has no merge.
        decide:
          unavailable ? "Drop this milestone or stop the program to keep working on it?" :
          (fell ? `Check milestone ${n} again once ${blocked ? "what was missing is there" : "you repaired the cause"}, ` : "") +
          (changed.length ? `${fell ? "merge" : "Merge"} ${fell ? "it" : `milestone ${n}`} into ${branch}, drop it` : "It left no changes to merge. Drop it") +
          ", or stop the program?",
        why:
          (blocked
            ? `milestone ${n} could not be checked: ${blocked}, which is no fault of its work.`
            : passed && changes.length
              ? "the stand passed with commits made after review. You decide whether to take those commits."
              : passed
                ? `milestone ${n} passed, and you asked to see it.`
                : `milestone ${n} did not pass (${outcome}).`) +
          (fell ? ` The stand of milestone ${n - 1} did not hold its work either, and this one was to repair that: two in a row are yours to decide on.` : "") +
          " The program waits for your answer.",
        facts: [
          `## ${milestone.title}\n\n${stored.brief?.done ?? stored.summary ?? ""}`,
          unavailable && publicStep(c.run.id, `preview-${at}`, "Preview and merge require clean worktrees at the listed commits"),
          changes.length && `## Changed since review\n\n${bullets(changes)}`,
          shows.length && `## What its stand showed\n\n${fell ? seen() : bullets(heads)}`,
          fell && !unavailable && `The cause is repaired on this machine, or by your commits on ${stored.branch}. After \`again\` the work is checked, and nothing is built anew before that.`,
          stored.rest && `## What its epic left out of the milestone\n\n${stored.rest}`,
          stored.brief?.owner.length && `## What it needs of you\n\n${bullets(stored.brief.owner)}`,
          `## Look at it yourself\n\n` +
            [
              up === null
                ? "No stand was started."
                : up.code === 0
                  ? `The stand is up until you answer. ${printed(stand, "stack-up")} Its output holds the addresses and the logins.`
                  : `The stand did not start (\`${stand.up}\` exited ${up.code})` + (shown ? "." : `:\n\n${up.tail}\n\n${printed(stand, "stack-up")}`),
              diffs.length && `What merging it adds to ${branch}:\n${diffs.join("\n")}`,
              ticket && `The milestone on GitHub: ${ticket}`,
            ]
              .filter(Boolean)
              .join("\n\n"),
        ],
        folded: {
          ...(fell ? {} : { "What its stand showed, whole": seen() }),
          "The summary of its build": stored.brief && stored.summary,
          "Where the work is":
            `The work, on ${stored.branch}:\n${bullets(stored.repos.map((r) => `\`${r.repo}\`: ${r.worktree}${r.issue ? `, ${r.issue}` : ""}`))}\n\n` +
            (issue ? `The program on GitHub: ${issue}${drafts}` : "The program keeps its history in T3."),
        },
        choices: [
          ...(fell && !unavailable ? [{ value: "again", description: "The cause is repaired: bring the stand up and check the work once more." }] : []),
          // A build that ended before it had a commit (its outcome says why) has nothing to take in.
          ...(changed.length && !unavailable ? [{ value: "merge", description: "Take it as it is. A reason goes to the next milestone's architect." }] : []),
          { value: "drop", description: "The next milestone starts without it. A reason goes to its architect." },
          { value: "stop", description: "End the program. The branch keeps the work; a new run goes on with it." },
        ],
      }, unavailable ? `## Preview unavailable\n\n${preview.reason}` : doors ? `## The stand's addresses and logins\n\nShown here only, not on GitHub.\n\n\`\`\`\n${doors}\n\`\`\`` : "");
      // A question withdrawn unanswered ends the program: merging is the owner's word.
      choice = Option.isSome(answer) ? answer.value.choice : "stop";
      if (unavailable && choice !== "drop") choice = "stop";
      if (!changed.length && choice === "merge") choice = "stop";
      if (needsOwner && choice !== "again") choice = "stop";
      reason = (Option.isSome(answer) && answer.value.reason?.trim()) || "";
    }
    yield* standDown(c, at);
    // The preview can be the first place a prerequisite is missing, including after QA delivery stopped the stand.
    if (choice === "again") return { choice, pinned: !!needsOwner };
    if (choice === "stop")
      return yield* end(`${milestone.title}: ${needsOwner ? `${blocker.script} exited 75` : outcome}. Not merged${stored ? `, its work is on ${stored.branch}` : ""}. ${where}`);
    const rest = stored.rest ?? null;
    const mark = ticket && closureMark(id, m, choice, fell, stored.repos, rest);
    if (mark && !fitsMarker(mark))
      return yield* end(`The closing record for ${ticket} exceeds the GitHub comment limit. Shorten the remaining task and replan before merging. ${where}`, "");
    // The milestone's issue and those of its repositories, closed with what became of the work. Its own is what a run
    // that goes on with the program reads (lib/program-told.mjs): the program does not go on before it is closed.
    const closeAll = (reason, note) =>
      Effect.gen(function* () {
        if (ticket === null) return;
        const merge = reason === "completed";
        // A failed close may be retried long after publication. Verify again inside the closing step.
        yield* step("gh-close", { returns: S.String }, Effect.gen(function* () {
          if (merge) yield* verifyHeads(branch, stored.repos);
          return yield* close(input.root, ticket, mark, note(stored.repos), reason);
        }));
        for (const r of stored.repos.filter((r) => r.issue))
          yield* step.try(`gh-close-${r.repo}`, { returns: S.String }, close(r.path, r.issue, mark, note([r]), reason));
      });
    // For the architect of the next milestone: the whole summary of the build.
    const report =
      `Milestone ${n}, "${milestone.title}": ${outcome}. ` +
      (choice === "merge" ? `It is merged into ${branch}.` : `The owner dropped it: ${branch} is without its work, which stays on ${stored.branch}.`) +
      (ticket ? ` Its issue: ${ticket}` : "") +
      (reason ? `\nThe owner said: ${reason}` : "") +
      (choice === "merge" && rest ? `\nIts epic built a part of it and left out, for a later milestone: ${rest}` : "") +
      `\n\n${stored.summary ?? ""}` +
      showed(seen());
    const before = choice === "merge" && ticket && rest ? { issue: ticket, rest } : null;
    const word = reason ? `\n\nThe owner said: ${reason}` : "";
    // Without an issue, settled in the same step as its work is taken or left: a run that goes on after this one starts
    // with the next milestone, also one that stopped before its build ran.
    const settled = () => (issue ? Effect.void : settledOf(id, n).set({ fell, report, before }));
    if (choice === "merge") {
      yield* step(`merge-${n}`, { returns: S.Number }, Effect.tap(mergeOf(input.root, setup, branch, stored), settled));
      if (issue) yield* step(`publish-${n}`, { returns: S.Void }, publishHeads(branch, stored.repos));
      yield* closeAll(
        "completed",
        (repos) =>
          `Merged into \`${branch}\`:\n\n${bullets(repos.map((r) => `\`${r.repo}\` at ${r.head}`))}\n\n${outcome}${word}` +
          (rest ? `\n\n🧩 **Built in part.** Left for a later milestone:\n\n${rest}` : ""),
      );
    } else {
      yield* step(`home-${n}`, { returns: S.Number }, Effect.tap(homeAll(setup, branch, stored.branch), settled));
      yield* closeAll("not planned", () => `Dropped: \`${branch}\` is without this work, which stays on \`${stored.branch}\`.\n\n${outcome}${word}`);
    }
    return { choice, report, before };
  });
