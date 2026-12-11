// What becomes of a milestone's work (program.mjs) once its stand was checked (lib/program-stand.mjs): the owner's look
// at it on that stand when they are to see it, then its merge into the program's branches or its drop, and its issues
// closed with what became of it.
import { settledOf } from "./program-keys.mjs";
import { LEFT, settledAt } from "./program-told.mjs";
import { doorsOf, printed, standDown, standUp } from "./program-stack.mjs";
import { home } from "./program-places.mjs";
import { close, gh, marker, push } from "./github.mjs";
import { bullets, git } from "./shell.mjs";
import { step } from "./step.mjs";

const S = Schema;

// The changes of the commit `head` of `to` over `from` on GitHub, once `to` is pushed; null when it has none. The
// commit and not the branch: it is what a merge takes.
const compare = (path, from, to, head) =>
  Effect.gen(function* () {
    if (!(yield* push(path, to, from))) return null;
    return `${yield* gh(path, "repo", "view", "--json", "url", "--jq", ".url")}/compare/${from}...${head}`;
  });

// A milestone joins the program's branch, which only ever moves forward: its build started from it. What joins is the
// commit the build ended on, not its branch, which may have moved since the owner was shown it.
const mergeOf = (setup, branch, epic) =>
  Effect.gen(function* () {
    for (const { repo, head } of epic.repos) {
      yield* home(setup.places[repo], branch);
      yield* git(setup.places[repo], "merge", "--ff-only", head);
    }
    return epic.repos.length;
  });
// A milestone left out: its folders go back to the program's branch, and its own branch keeps its work.
const homeAll = (setup, branch) =>
  Effect.gen(function* () {
    for (const place of new Set(Object.values(setup.places))) yield* home(place, branch);
    return Object.keys(setup.places).length;
  });

export const showed = (seen) => (seen ? `\n\nWhat its stand showed:\n${seen}` : "");

// `{ choice, report, before }` of a milestone's build that ended with a result, from the run's context `c`: "merge" or
// "drop", and what the next milestone gets of it; a stop ends the program (`end`). `shown` is the stand
// the checks left up (lib/program-stand.mjs), `shows` what the stands showed. Work that `fell` (its build passed and its
// stand did not; `blocked`: what stood in the way of checking it) is merged unasked, for the next milestone to have
// the code it repairs. When the milestone before it fell too, the agents had their turn and the owner decides, with
// "again" besides: they repair what it was (a tool of the host, a commit on the milestone's branch), the work is
// checked once more, and this is asked again as the `round` after.
export const settle = (c) =>
  Effect.gen(function* () {
    const { input, id, n, m, branch, headline, issue, read, setup, where, milestone, ticket, stored, passed, fell, blocked, round, shown, shows, outcome, publish, status, asking, end } = c;
    const at = round ? `${n}-again${round}` : `${n}`; // the steps of this round
    const seen = () => shows.join("\n\n");
    // What happens to the milestone's work. The owner sees one whose build did not pass, the second in a row that fell,
    // and one that passed only when they asked to see the milestones and this one has something to show; any other is
    // merged unasked.
    const twice = fell && (yield* step(`fell-${at}`, { returns: S.Boolean }, Effect.map(settledAt(input.root, issue, id, n - 1), (last) => last?.fell === true)));
    const look = stored !== null && (fell ? twice : !passed || (input.autoMerge === false && milestone.review !== false));
    let choice = stored && !look ? "merge" : "stop";
    let reason = "";
    // The owner tries the work on its stand instead of reading its code: the one the checks left up, else one brought up now.
    const { stand, up } = shown ?? (look ? yield* standUp(c, stored, at) : { stand: null, up: null });
    if (look) {
      // What the owner merges: the milestone's diff over the program's branch, and the pull requests it joins.
      const diffs = [];
      if (issue)
        for (const r of stored.repos) {
          const shown = yield* step.try(`gh-diff-${at}-${r.repo}`, { returns: S.NullOr(S.String) }, compare(r.path, branch, stored.branch, r.head));
          if (shown.outcome === "failed" || shown.value) diffs.push(`- \`${r.repo}\`: ${shown.outcome === "done" ? shown.value : shown.reason}`);
        }
      const drafts = yield* publish(`ask-${at}`, false);
      yield* status(`gh-review-${at}`, ticket, "In review");
      const material = [
        up === null
          ? "No stand: the root's t3.json has no script named stack-up."
          : up.code === 0
            ? `The stand is up until you answer. ${printed(stand, "stack-up")} Its output holds the addresses and the logins.`
            : // What a stand of the checks printed is below, in what it showed.
              `The stand did not start (\`${stand.up}\` exited ${up.code})` + (shown ? "." : `:\n\n${up.tail}\n\n${printed(stand, "stack-up")}`),
        stored.rest ? `## What its epic left out of the milestone\n\n${stored.rest}` : "",
        shows.length ? `## What its stand showed\n\n${seen()}` : "",
        `The work, on ${stored.branch}:\n${bullets(stored.repos.map((r) => `\`${r.repo}\`: ${r.worktree}${r.issue ? `, ${r.issue}` : ""}`))}`,
        diffs.length ? `What merging it adds to ${branch}:\n${diffs.join("\n")}` : "",
        ticket ? `The milestone on GitHub: ${ticket}` : "",
        issue ? `The program on GitHub: ${issue}${drafts}` : `The program is not on GitHub: ${read.reason}`,
      ]
        .filter(Boolean)
        .join("\n\n");
      // The addresses and the logins of the stand, for the owner to try it: in T3 only, never on GitHub.
      const doors = up?.code === 0 ? (yield* step(`doors-${at}`, { returns: S.String }, doorsOf(stand))).trim() : "";
      const answer = yield* asking(`owner-merge-${at}`, {
        title: `Milestone ${n} ${passed ? "passed" : blocked ? "could not be checked" : "did not pass"} · ${headline}`,
        kind: "owner",
        // The decision comes first: the summary below it is a report, and read alone it asks nothing.
        data: {
          question:
            (blocked
              ? `Milestone ${n} could not be checked: ${blocked}, which is no fault of its work (below: what was missing). ` +
                `Check it again once that is there, merge it into ${branch} unchecked, drop it, or stop the program?`
              : `${passed ? `Milestone ${n} passed, and you asked to see it` : `Milestone ${n} did not pass (${outcome})`}: ` +
                `${fell ? "check it again once you repaired the cause, " : ""}` +
                // The question names the choices it gives: a build that left no commit has no merge.
                `${stored.repos.length ? `merge it into ${branch}, drop it` : "it left no commit to merge: drop it"}, or stop the program?`) +
            (fell ? ` The stand of milestone ${n - 1} did not hold its work either, and this one was to repair that: two in a row are yours to decide on.` : "") +
            ` The program waits for your answer.\n\n` +
            `${milestone.title}\n\n${material}\n\n## The summary of its build\n\n${stored.summary ?? "(none)"}`,
        },
        choices: [
          ...(fell ? [{ value: "again", description: `The cause is repaired, on this machine or in your commits on ${stored.branch}: bring the stand up and check the work once more. Nothing is built again before that.` }] : []),
          // A build that ended before it had a commit (its outcome says why) has nothing to take in.
          ...(stored.repos.length ? [{ value: "merge", description: "Take it into the program's branches as it is; a reason goes to the architect of the next milestone." }] : []),
          { value: "drop", description: "Leave it out: the next milestone starts without it. A reason goes to the architect." },
          { value: "stop", description: "End the program here. The milestone's branch keeps its work, and a new run of the program goes on with it, your commits there included." },
        ],
      }, doors ? `## The stand's addresses and logins\n\nShown here only, not on GitHub.\n\n\`\`\`\n${doors}\n\`\`\`` : "");
      // A question withdrawn unanswered ends the program: merging is the owner's word.
      choice = Option.isSome(answer) ? answer.value.choice : "stop";
      reason = (Option.isSome(answer) && answer.value.reason?.trim()) || "";
    }
    const down = yield* standDown(c, at);
    if (choice === "again") return { choice };
    if (choice === "stop")
      return yield* end(`${milestone.title}: ${outcome}. Not merged${stored ? `, its work is on ${stored.branch}` : ""}. ${where}${down}`);
    // The milestone's issue and those of its repositories, closed with what became of the work. Its own is what a run
    // that goes on with the program reads (lib/program-told.mjs): the program does not go on before it is closed.
    // shortcut: a run that T3 retires between the merge and this step leaves the milestone open, and it is planned again
    // with its work already there; close it in the step of the merge once that happens.
    const closeAll = (reason, note) =>
      Effect.gen(function* () {
        if (ticket === null) return;
        const mark = marker("program", id, m, "closed");
        for (const r of stored.repos.filter((r) => r.issue))
          yield* step.try(`gh-close-${r.repo}`, { returns: S.String }, close(r.path, r.issue, mark, note([r]), reason));
        yield* step("gh-close", { returns: S.String }, close(input.root, ticket, mark, note(stored.repos), reason));
      });
    const rest = stored.rest ?? null;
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
      yield* step(`merge-${n}`, { returns: S.Number }, Effect.tap(mergeOf(setup, branch, stored), settled));
      yield* closeAll(
        "completed",
        (repos) =>
          `Merged into \`${branch}\`:\n\n${bullets(repos.map((r) => `\`${r.repo}\` at ${r.head}`))}\n\n${outcome}${word}` +
          (rest ? `\n\n${LEFT}${rest}` : ""),
      );
    } else {
      yield* step(`home-${n}`, { returns: S.Number }, Effect.tap(homeAll(setup, branch), settled));
      yield* closeAll("not planned", () => `Dropped: \`${branch}\` is without this work, which stays on \`${stored.branch}\`.\n\n${outcome}${word}`);
    }
    return { choice, report, before };
  });
