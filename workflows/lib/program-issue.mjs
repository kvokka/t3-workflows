// The issue a program opens itself and the issue of a milestone, a sub-issue of the program's (program.mjs).
import { foundIssue, subIssue, subIssues } from "./github.mjs";

export const programBody = (goal, branch) =>
  `The goal: ${goal}\n\nBuilt milestone by milestone by the T3 workflow \`program\` on the branch \`${branch}\` of the root and of every repository. Each milestone is a sub-issue and a comment here; the pull requests from \`${branch}\` stay drafts until the goal is reached, and merging them is the owner's.`;

const HELD = 100; // the sub-issues GitHub takes under one issue

// The address of the milestone's issue, made or brought up to date (`subIssue` of lib/github.mjs); null when the
// program's `issue` is full without it. That refusal is for good, so the run ends on it, and it is found before the
// new issue is opened; any other failure is the step's, which T3 runs again.
export const milestoneIssue = (cwd, issue, mark, title, body) =>
  Effect.gen(function* () {
    const held = yield* subIssues(cwd, issue);
    if (held.length >= HELD && !held.includes((yield* foundIssue(cwd, mark))?.url)) return null;
    return yield* subIssue(cwd, issue, mark, title, body);
  });
