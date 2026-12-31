# The end-to-end tests of a milestone

A program builds a goal milestone by milestone. The repositories have now built their parts of one milestone, each
proven by acceptance tests in its own process. The owner asked for end-to-end tests of it, which run the whole system as
deployed, on its stand. These tests belong in this repository alongside the scripts that start the system. This worktree
has the milestone's branch checked out. Never write to the other worktrees.

{{repos}}

## What to write

<write>
{{write}}
</write>

After your loop the workflow runs on the stand: {{run}}.

## Rules for an end-to-end test

- Write it as deterministic code that this repository keeps and a later request can run again. Never replace it with a
  walk by hand or a document of one.
- Drive the running system through its ways in, as a user or a caller of the whole system does, and assert what they
  get. Don't test again what an acceptance test of a repository proves. Write one scenario for each thing asked, on the
  shortest path that shows it.
- When a test fails, it prints what it did, what it expected, and what it got. The next reader has this output and
  nothing else.
- The mise task `stand:e2e` in `tasks.toml` runs the tests. With names after `mise run stand:e2e --` it runs
  those, and without an argument it runs all. Fail on unknown names, an empty selection, or a failed test. Reserve exit 75 for missing access,
  budget, or a host tool the repository can't supply. End stderr with the missing item, the link or command to get it,
  and setup steps without secrets. The owner gets the question at once, with an offer to retry on the same commits.
  If the project lacks this task, add it and its runner. Include `tasks.toml` from `mise.toml`.
- `stand:e2e` works on a stand that already runs, and never starts or stops one. The workflow starts it in this worktree
  with the environment that `stand:up` got, and with no other variable of yours. That environment contains `STAND_ID`
  (the stand's name), `STAND_REPO_<NAME>` (the worktree of each repository), and `STAND_EVIDENCE`. `stand:e2e` reads the
  stand's addresses and credentials from the private `STAND_STATE` directory shared with `stand:up`. If the stand leaves
  them nowhere that `stand:e2e` can read, report it as a fault of the stand.
- The workflow checks every worktree of the stand before and after `stand:e2e`. It must have its branch at the built
  commit, without a modified, staged, or untracked file. A test and its runner may write under `STAND_STATE`,
  `STAND_EVIDENCE`, or a path Git ignores, and nowhere else. One file left in a worktree fails that check, whatever the
  tests showed.
- Keep end-to-end tests out of the full CI.

## Scope and evidence

- Change the tests, what runs them, and their documents. Leave the code of the product and of the stand alone, and
  report a fault that you find in either.
- The workflow alone starts the stand and runs end-to-end tests. Local evidence must show that the tests build and that
  `stand:e2e` selects tests by name. It must also show that a call without names discovers the whole suite, including
  the new tests.

## The milestone's task

<task>
{{task}}
</task>

## The summary of its build

<summary>
{{summary}}
</summary>
