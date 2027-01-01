---
type: Guide
title: Program
description: Build a large goal milestone by milestone, decide what needs you and finish with pull requests to merge.
tags: [program, milestones, planning, qa, pull requests]
---

# Program

`program` builds a goal that takes more than one feature, such as a first version of a product. It works in milestones.
After the build of a milestone it can check the result on a running system. It merges the work into its own branches
and plans the next milestone. You merge the pull requests into the default branches at the end.

```mermaid
flowchart TD
  goal([goal]) --> plan["Architect: plan the next milestone"]
  plan -->|goal reached| finish["Final CI and review of the goal"]
  finish -->|gaps| plan
  finish -->|complete| pulls([pull requests ready for you])
  plan --> build["Build: an epic, or a review loop in one repository"]
  build -->|passed| stand["Stand: end-to-end tests and QA"]
  build -->|failed| you{{"You: merge, drop, or stop"}}
  stand -->|"falls short: build again, at most twice"| build
  stand -->|"passed, or first to fall short"| merge["Merge into program/id"]
  stand -->|"second milestone in a row to fall short"| you
  you -->|merge| merge
  you -->|drop| plan
  merge --> plan
```

## Start a program

[Connect the project](connect.md) and give the platform repository a GitHub address as its remote `origin`. In a product
with one repository, that repository takes the place of the platform. A [stand](stand.md) lets the program check
milestones on the running system. Its scripts can come with the first milestone.

1. Write the goal into a file, such as `PRD.md`, with criteria that somebody can check. Commit it.
   Any name works except `ROADMAP.md`, which holds the plan. A short goal can also stand in the input as text.
   The program refuses to start with a file that the base branch lacks.
2. Start the run in the main checkout. Create the [key](follow.md#start-a-run) first.

   ```sh
   t3 workflow start program --key "$key" \
     --input "$(jq -n --arg project "$PWD" --arg goal PRD.md '{$project, $goal}')"
   ```

3. Open the issue that the program creates in the platform repository. To use an existing issue, give its
   address as `issue`.

Each milestone runs as a workflow run of its own and starts the next one. The first eight characters of the first run
ID form the program's ID. You find it in the branch `program/<id>`.

## A milestone

1. **Plan.** The architect reads the goal, the plan in `ROADMAP.md`, the report of the last milestone and
   [your comments](#comment-on-the-issue). It details the next milestone and commits the updated plan to `program/<id>`.
2. **Build.** An [epic](epic.md) builds the milestone. In a product with one repository a
   [review loop](review-loop.md) builds it, after a reviewer checked the plan.
3. **Check.** On a stand, the program [tests and uses the result](#check-a-milestone) if a user can see something new.
4. **Merge.** The program moves `program/<id>` forward to the accepted commits and pushes it. Then it closes the issue
   of the milestone and updates the draft pull requests into the default branches.

### Check a milestone

The architect lists what a user can newly do. A QA session performs each action once on the stand, through the addresses
and commands that `stand:up` printed. It saves a picture or a text file for each action.
For a product in one repository, the plan reviewer checks how QA can perform each action before the build starts.
If the stand lacks a required command or address, the build task must include it.
The milestone's issue shows the results with links to them.

QA leaves the stand running for the workflow. To check shutdown, use a disposable instance within the stand
or an acceptance test. If the check needs the stand itself to stop, QA saves what it observed and reports
what remains to verify. The next milestone inherits the blocked check.

For end-to-end tests, ask in the goal or in a comment on the issue. A review loop then
writes missing tests before the stand starts. If a test fails because of a mistake in the test, a loop repairs it and
the tests run once more.

| Result in the report | Meaning | Next |
| --- | --- | --- |
| ✅ Done | The build passed, and so did the planned checks on the stand | The program merges |
| ❌ Not done | A user gets less than the task asks | The program builds the milestone again, at most two times. It skips this if the epic left a part of the milestone out |
| ⛔ Not checked | A script lacks or timed out, or QA had no access | The program doesn't build again |

The program then merges even a milestone that failed or missed its check, because the next one repairs it. That
milestone also gets the open checks. If it fails too, [you decide](#your-part).

## Your part

The program merges a passed milestone without asking. It asks you in these cases:

| Case | Answers |
| --- | --- |
| The build ended without a passed review | `merge`, `drop`, `stop` |
| The second milestone in a row failed or missed its check | `again`, `merge`, `drop`, `stop` |
| You changed commits before you chose `again` | `merge`, `drop`, `stop` |
| The next milestone can't start from the commits, such as without [full checks](connect.md#give-a-project-its-checks) or without the goal | `again`, `drop`, `stop` |
| `autoMerge` has the value `false`, and the milestone shows something new | `merge`, `drop`, `stop` |
| A script of the stand [needs something from you](stand.md#ask-for-a-missing-prerequisite) | `again`, `stop`. After a build that didn't pass, all four |

| Answer | Effect |
| --- | --- |
| `merge` | The program takes the work as it stands. Your reason goes to the next architect |
| `drop` | The program goes on without the work, which stays on its branch. Uncommitted files go to the stash `left on <branch>` |
| `again` | The program checks the work once more. Choose it after you repaired the cause, on the server or with commits on the milestone's branch |
| `stop` | The program ends. The branch keeps the work |

If the project has a stand, it runs until you answer. The question in T3 shows how to read the addresses.
[Follow a run](follow.md#answer-a-question) explains how to answer.

### Comment on the issue

Write directions and wishes as comments on the program's issue. The architect of the next milestone reads those of
[trusted users](connect.md), up to 20 at a time, and marks each with 👀. After an edit it reads the
comment again. The plan on the issue says what the architect made of them.

A comment doesn't interrupt the current milestone. To end the program after it, comment `/t3 stop`. See
[the other commands](commands.md).

## Reach the goal

The architect claims the goal once each criterion has evidence, such as a test or a page of the documentation. Then the
program takes these steps:

1. Find each piece of evidence on `program/<id>`.
2. Run full CI in the platform and in each changed repository.
3. Start another session that compares the goal with the code and the evidence.
4. Push the final commits, mark the pull requests ready and comment the result on the issue.

A draft can still show an earlier commit during step 3. If required checks start when the pull requests leave
draft, the architect lists those checks and who will verify them. Check their results on the published commits
before merging.

Gaps go back to the architect, who plans another milestone. A new comment of yours also reaches the architect
and turns the pull requests back into drafts. It reads the comments a last time right before it tells the end on the issue.

With `PRD.md` in the root of the repository as the goal, the architect removes that file and the links to it in its last
commit. Git keeps the text, and the final report gives the commit that still has it. The review also compares the file
with its first version. It refuses to drop a criterion without your word.

Review and merge the pull requests yourself.

## Issues and pull requests

| Place | Content |
| --- | --- |
| Program's issue | A comment for each plan and each finished milestone, questions, and the end |
| Milestone's issue | A sub-issue with the task, the epic's plan and the results of the stand. Closing it records the merged commits |
| Pull requests | One for each changed repository, from `program/<id>` into the default branch. Drafts until the program reaches the goal |

Folded tables under the report of a milestone count the [hints](review-loop.md#hints-between-runs), the tokens, and the
context of each session. To get them for any run, use this in the folder of the workflows:

```sh
bin/usage.mjs <run>
```

If the program opened its issue itself and has one pull request, merging that pull request closes the issue. Otherwise
close the issue yourself after the last merge.

If you close the issue earlier, you end the program and the runs it started. They look at the issue before each session,
script, question, and push. The branches keep the work. To go on, open the issue again and comment `/t3 resume`. A run
can also pause with `Somebody closed <issue>` instead of an end. To give it up, [cancel it](follow.md).

Don't edit or close the issues of milestones. The program reads its own position from them. If you close one as
not planned, the program treats the milestone as dropped. If you close one as completed, reopen it before you go on.

## Go on with a program

Go on after a stop, a cancellation, the limit of `milestones`, or an [update of the workflows](server.md#update). Comment
`/t3 resume` on the program's issue. This uses [the saved input](commands.md).

To start by hand, [check the program](connect.md#check-a-program-before-it-goes-on) first. The check shows whether an epic or
a review loop builds the milestones, and the commit each repository goes on from. Then create a new key and give the ID
with the same `project`, `goal`, `issue` and settings. The file of another goal needs a commit on `program/<id>` first.

```sh
t3 workflow start program --key "$key" \
  --input "$(jq -n --arg project "$PWD" --arg goal PRD.md --arg program "<id>" --arg issue "<issue>" \
    '{$project, $goal, $program, $issue}')"
```

- **It reads GitHub** to find the last merged or dropped milestone. An open milestone gets a new plan on the same
  issue. Its new build takes over the commits, uncommitted changes, reports, and your answers. To start it from
  nothing, say so in a comment.
- **It refuses to start** while another run of the program works. The message says
  `the program <id> is still under way`. Resume a paused run instead. It cancels runs of an older workflow version itself.
- **It takes ready pull requests back to draft** before it adds more work to them. A program also does this when somebody
  makes one ready while it works.
- **It keeps the repositories.** You can add one to `engineering/platform.toml`. Removing or renaming one stops the
  program.
- **It moves to another server** with its branches on GitHub. Clone and connect the repositories there, and give the new
  server [the key](connect-commands.md#keep-a-signed-and-sealed-copy) that signed the comments. Without that key a run counts
  none of them as its own and refuses to go on. Uncommitted work, reports, and answers remain on the first server.

GitHub takes 100 sub-issues for an issue. After that, start a new program with the same goal and `program/<id>` as
`base`.

## Input

Pass these fields as JSON to `t3 workflow start program`. Give paths in absolute form, except in `goal`.

| Field | Default | Value |
| --- | --- | --- |
| `project` | Required | The main checkout of the platform repository, or of the product's one repository, registered as a project in T3 |
| `goal` | Required | The path of a committed file in the repository, or the goal as text |
| `issue` | A new issue | The address of an issue in the repository of `project` that the program reports to |
| `thread` | None | The ID of a T3 thread that keeps the reports |
| `base` | `HEAD` of each checkout | The branch or commit the program starts from |
| `autoMerge` | `true` | `false` shows you each passed milestone with something to see before the merge |
| `milestones` | `10` | The most milestones from this start on. A positive integer |
| `approvePlan` | `false` | Ask you to approve the plan of each milestone |
| `ciCycles` | `15` | The most runs of full CI for each loop |
| `reviews` | `3` | The most reviews for each loop |
| `planReviewers` | One reviewer with the role `plan_reviewer` | [As for an epic](epic.md#input) |
| `seamReview` | `true` | [As for an epic](epic.md#input). No effect with one repository |
| `roles` | [The settings](settings.md) | Another client, model, or effort by role. All builds use them too |
| `program` | None | The ID of a program to [go on with](#go-on-with-a-program) |

The workflows set `chain` and `writers` for each other. Leave them out.
