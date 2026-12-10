// The issue of a milestone (program.mjs), a sub-issue of the program's issue.
import { foundIssue, subIssue, subIssues } from "./github.mjs";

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
