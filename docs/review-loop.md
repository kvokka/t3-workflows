---
type: Guide
title: Review loop
description: Take one task in one repository through a coder, full CI and an independent review until the review passes.
tags: [review-loop, ci, review, hints]
---

# Review loop

`review-loop` works on one task in one repository. A coder changes the code, full CI checks the commit, and a
reviewer reads the finished work. The loop repeats until a review passes or a limit ends it.
[An epic](epic.md) starts one for each repository. In a product with one repository,
[a program](program.md) starts one for each milestone.

```mermaid
flowchart TD
  task([task]) --> coder["Coder: a new session each round"]
  coder -->|needs you| question{{You}}
  question -->|answer| coder
  coder -->|"wants CI, or done"| ci["Full CI outside the session"]
  ci -->|red, or the coder has more to do| coder
  ci -->|green and done| reviewer["Reviewer: reads code and evidence"]
  reviewer -->|blocking findings| coder
  reviewer -->|passed| summary([summary for you])
  ci -->|limit, or no progress| summary
  reviewer -->|limit| summary
```

The loop commits to the branch you started it on. Pushing and merging remain your part.

## Prepare the checkout

[Connect the project](connect.md) first. Then choose where the loop works:

- With `worktree`, in that folder. It has to belong to the repository in `project`.
- With `thread`, in the worktree of that thread, if it has one.
- Without either, in the main checkout.

Check out the branch that gets the commits, then commit or stash all changes. The loop refuses a checkout with
uncommitted files or a detached `HEAD`. It also refuses one that another run still uses.
Then [start the run](follow.md#start-a-run).

Write the task for somebody who never saw your conversation. State the goal, your decisions, the limits of the
work, and how to check the result. For a product change, describe the scenario that has to work.

## A round

### Coder

Each round starts a new coder session. It gets the task, the last review, the latest report, your answers and the
result of the last CI. The coder runs targeted tests, commits, and hands off with one of these results:

| Result | Next |
| --- | --- |
| `done` | The task seems complete. After green CI a reviewer gets it |
| `ci` | The next step needs the result of CI, or the context runs low. A new coder goes on with the result |
| `blocked` | [You get a question](follow.md#answer-a-question). Your answer starts the next coder |

CI often outlasts the prompt cache of the provider. The old thread would then pay for its whole context again.
A new session costs less.

### Tests and checks

After each handoff the workflow runs the [full checks](connect.md#give-a-project-its-checks) in the checkout.
It reads the command and time limits at the coder's commit. A change to the task definitions outside that
commit fails CI. The workflow stops the command at the [time limit](connect.md#change-the-time-limits).
A commit without a usable command or budget goes back to a coder without CI.

The review needs a green CI on a clean commit. CI also counts as failed when it leaves changed files,
another commit, or another branch behind. The workflow reuses a green result for the same commit, branch, and
command. A coder can confirm it with `done` and doesn't cause another CI run.

A coder can also request up to three commands outside CI, each with a limit of one hour. The next coder and the
reviewer get the results, also those from before a cancellation. They never decide the review.

The loop ends with `no progress` when CI fails twice in the same way on the same commit. The names of the failed tests
decide, in any order. Without such names, the lines with an error decide.

### Review

The reviewer reads the change since `base`, the tests, the logs, and the reports. It doesn't edit files or run
checks. A finding blocks the pass under these conditions:

- The work would end up wrong, unsafe, or unfinished.
- It breaks a criterion of the task, a law of the project or a result that a real user gets.
- The reviewer can show it, and its fix belongs to the task.

Everything else counts as desirable and never sends the work back. The loop passes when a review has no blocking
finding and the checkout still has the reviewed commit without changes.

The review also gives a score from 0 to 10. The score shows you where the work stands. It doesn't affect the pass.

After an invalid result, a new reviewer reads the same commit. After a second one the loop stops.

## The end

A summary session reports what the loop finished, what remains, what you decided, and which steps need you.
[The report](follow.md#read-the-reports) and the result in T3's store contain it:

| Field | Value |
| --- | --- |
| `disposition` | `passed` or `stopped` |
| `outcome` | How the loop ended, such as `passed: CI 2/15 · review 1/3 · 9/10` |
| `worktree`, `branch`, `head` | Where the work ended |
| `score` | The last score, or `null` |
| `summary` | The summary, or `null` |
| `comparison` | The approved [before and after pictures](#before-and-after), if any |

Review the commits and merge them yourself.

## Continue a run

An ended run never restarts. To go on after a limit, a stop, or a cancellation, start a new run with `continue`. Use
the main checkout. Add `worktree` if the first run worked in another folder.

```sh
key=$(bun -p 'crypto.randomUUID()') && echo "$key"
t3 workflow start review-loop --key "$key" \
  --input "$(jq -n --arg project "$PWD" --arg run "<run>" '{$project, continue: $run}')"
```

The new run takes over the task, reports, reviews, your answers, and the base. It gets new limits and runs its own CI.
Add `task` to give a follow-up, such as `Also export the totals`.

- The first run has to have ended. [Resume a paused run](follow.md#states) instead.
- Keep the original checkout on its branch. Commit or stash what a stopped session left there.
- A new `base` has to descend from the first one.

## Before and after

When the project can check individual pages, the coder checks the pages it changed before recording the comparison.
A later commit would invalidate the capture. Findings that arrive after submission go to the next round.

For a change that users can see, the coder saves the same scenario twice: at the base and at its commit. The pair
consists of `before.png` and `after.png`, or `.txt` files for plain output, each up to 500 KiB. The reviewer checks
that both show the stated commits and contain no private data. Without this approval the work goes back to a coder.

A loop that you started keeps the pair on the server. The report links its files. An epic or a program pushes
approved pairs to a branch of their own and shows them in the pull request. It publishes the exact files the reviewer
saw. Some Git hooks cut the spaces at the end of a line. If a hook on the server changes a file, the pair stays on the
server and the report gives this reason.

The plugin `before-after` takes the pictures if the coder's client has it.

## Hints between runs

A session can leave a hint for later sessions in the same project, such as a test filter that matches no test.
A brief shows at most three hints that fit the task, the changed files, or the last failure.

Sessions check a hint before they use it. It can't change the task, the laws, CI, or a review.

| Event | Effect |
| --- | --- |
| A session offers a hint | Later sessions of this and other runs see it for 48 hours, or 6 hours for a passing condition |
| Another session confirms it with new evidence from the files | A hint without a passing condition lasts 7 days, or 30 days after confirmations from two other runs |
| A session disproves it | It disappears, and nobody can offer it again until it expires |
| The files it cites or their executable bit, the CI command, the laws, agent instructions or hooks of the project change | It disappears |
| The project takes laws from a platform repository that the server has no copy of, and that repository gets a new commit | It disappears |

Other branches see a hint after a merge that keeps its commit. When two other runs confirmed it, the architect of an
epic or a program sees it too and can plan a lasting fix.

To forget all hints of a project, find its key with `t3 workflow store list review-loop/hints/` and pass
it to `t3 workflow store delete`.

## Input

Pass these fields as JSON to `t3 workflow start review-loop`. Give paths in absolute form.

| Field | Default | Value |
| --- | --- | --- |
| `project` | Required | The main checkout of the repository, registered as a project in T3 |
| `task` | Required without `continue` | The whole task. With `continue`, a follow-up |
| `thread` | None | The ID of a T3 thread. It chooses the checkout and keeps the reports |
| `worktree` | See [Prepare the checkout](#prepare-the-checkout) | The folder to work in |
| `base` | `HEAD`, or the base of the continued run | The commit from which the reviewer reads the change |
| `continue` | None | The ID of an ended run |
| `ci` | The project’s [full checks](connect.md#give-a-project-its-checks) | A command that replaces full CI in a standalone run |
| `issue` | None | The address of an issue. It gets the start, the questions, and a cancellation, but no final report. If you close it, the loop ends before its next session, script, or question |
| `ciCycles` | `15` | The most runs of full CI. A positive integer |
| `reviews` | `3` | The most reviews. A positive integer |
| `roles` | [The settings](settings.md) | Other clients, models or efforts for `coder`, `reviewer` and `summarizer`, such as `{"reviewer":{"model":"sonnet"}}` |

Workflows set `parent` for each other. Leave it out.
