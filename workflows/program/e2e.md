# The end-to-end tests of a milestone

A program builds a goal milestone by milestone, and one milestone was just built, each repository its part, held by
acceptance tests in its own process. The owner asked for end-to-end tests of it: tests that run the whole system as
it is deployed, on its stand. You write them here, in the root repository, which holds the scripts that bring the
system up from the work of every repository. This worktree is on the milestone's branch. The worktrees of the other
repositories, which you read and never change:

{{repos}}

## What to write

<write>
{{write}}
</write>

After your loop the workflow runs on the stand: {{run}}.

## How an end-to-end test is made

- It is code: deterministic, kept in this repository, run again on a later request. Never a walk by hand, and no
  document of one.
- It drives the running system through its ways in, as a user or a caller of the whole system does, and asserts what
  they get. What an acceptance test of a repository holds it does not test again: one scenario for each thing asked,
  on the shortest path that shows it.
- It waits for an event, under a limit, never for a fixed time. It makes the data it needs and removes it. When it
  fails it prints what it did, what it expected and what it got: its output is all the next reader has.
- The script `stack-e2e` of this repository's `t3.json` runs them: the names of tests as its arguments run those,
  no argument runs all, and it exits non-zero when one fails. Reserve exit 75 for missing access, budget or a
  host tool the repository cannot supply. End stderr with the missing item, the link or command to get it and
  setup steps without secrets. The program asks the owner immediately and offers to retry on the same commits.
  Where the root has no such script, write it and the project's task for end-to-end tests behind it where
  its rules name one.
- `stack-e2e` runs against a stand that is up: it starts none and stops none. The workflow starts it in this
  worktree with the environment `stack-up` was given (`EPIC_ID`, the stand's name, with `EPIC_ROOT`,
  `EPIC_REPO_<NAME>`, the worktree of each repository, and `EPIC_EVIDENCE`) and no other variable of yours. It
  finds the stand's addresses and logins where `stack-up` leaves them under that name: read that script for where.
  One that leaves them nowhere `stack-e2e` can read is a fault of the stand, for your report.
- No end-to-end test is part of the full CI.

## What you change, and what you cannot do now

- Only the tests, what runs them and their documents. No code of the product and none of the stand: a fault of
  either that you come upon is for your report.
- Start no stand and run no end-to-end test. Check locally that the tests build, that `stack-e2e`
  selects tests by name and that a call without names
  discovers the whole suite, including the tests you wrote. A failing test comes back with its output and
  the stand running. A rebuilt epic on a different branch gets a new repair loop on that branch.

## The milestone's task

<task>
{{task}}
</task>

## The summary of its build

<summary>
{{summary}}
</summary>
