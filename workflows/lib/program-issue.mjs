// The issue a program opens itself and the issue of a milestone, a sub-issue of the program's (program.mjs).
import { foundIssue, subIssue, subIssues } from "./github.mjs";

// The body of the issue a program opens itself, and the goal read back from it. An issue the owner wrote is the goal.
const GOAL = "The goal: ";
const BUILT = "\n\nBuilt milestone by milestone by the T3 workflow `program` on the branch ";
export const programBody = (goal, branch) =>
  `${GOAL}${goal}${BUILT}\`${branch}\` of the root and of every repository. Each milestone is a sub-issue and a comment here; the pull requests from \`${branch}\` stay drafts until the goal is reached, and merging them is the owner's.`;
export const goalOf = ({ title, body }) => {
  const text = body.replaceAll("\r\n", "\n"); // as GitHub keeps a body edited in the browser
  const end = text.indexOf(BUILT);
  return text.startsWith(GOAL) && end > 0 ? text.slice(GOAL.length, end) : `${title}\n\n${text}`.trim();
};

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
