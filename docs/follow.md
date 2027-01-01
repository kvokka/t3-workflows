---
type: Guide
title: Follow a run
description: Start a run, answer its questions, act on its state and find the work it leaves.
tags: [runs, questions, cancel, storage, limits]
---

# Follow a run

Use this guide for every workflow. The pages about [review loops](review-loop.md), [epics](epic.md), and
[programs](program.md) explain what each does and list its input. You can also start and stop runs from
[a GitHub issue](commands.md).

## Start a run

Run these steps on the T3 server, in the main checkout of a [connected project](connect.md).

1. Write the task to a file outside the checkout. A new file inside it makes a review loop refuse to start.

2. Create a key for the run and keep it.

   ```sh
   key=$(bun -p 'crypto.randomUUID()') && echo "$key"
   ```

3. Start the workflow with its input as JSON.

   ```sh
   t3 workflow start review-loop --key "$key" \
     --input "$(jq -n --arg project "$PWD" --rawfile task ../task.md '{$project, $task}')"
   ```

   T3 prints the ID of the run, its state and its title:

   ```text
   dbc2cdcb3c64b7a919b3298a0921d371  running    review-loop  review-loop c0d3375e-c0a1-449f-8562-880cd548b098
   ```

If the reply gets lost, repeat the command with the same key and input. T3 returns the first run instead
of starting a second one. Create a new key for every other run.

In a T3 session, add the thread to the input: `--arg thread "$T3CODE_THREAD_ID"` and `$thread`. T3 then keeps
[the reports](#read-the-reports) under that thread.

T3 refuses an input without a required field or with a field the workflow doesn't know. Look for the field in the error.

## Look at runs

Open **Workflows** in T3. **Needs you** lists the questions. **All runs** shows the steps of each run and the thread of
each session. In a terminal, use these commands:

| To see | Run |
| --- | --- |
| The latest runs | `t3 workflow list` |
| One run with its steps | `t3 workflow show <run>` |
| Results of the steps and more fields | `t3 workflow show <run> --json` |
| Questions that wait for you | `t3 workflow questions` |
| An epic and its loops | `t3 workflow list --tag epic/<id>` |
| The runs of a program | `t3 workflow list --tag program-<id>` |
| The build of milestone 3 with its loops | `t3 workflow list --tag m3`, or `m3.2` for its second attempt |
| Runs that a thread started | `t3 workflow list --subject <thread>` |

`<id>` stands for the first eight characters of a run ID: of the epic, or of the program's first run.

While a script runs for minutes, T3 adds what it prints once a minute as `<step>/out-<n>`.

## States

| State | Meaning | What to do |
| --- | --- | --- |
| `running` | The run works | Wait |
| `waiting` | The run needs your answer, or a run it started still works | Look for a [question](#answer-a-question) |
| `paused` | A step failed. `t3 workflow show <run>` names it and its error | Fix the cause, then run `t3 workflow resume <run>`. T3 also repeats the step by itself, three times: after 5, 20, and 80 minutes |
| `completed` | A review loop passed, a milestone ended, or an epic finished. Read the [result](#read-the-reports) of an epic: it can say `failed` | Merge, or go on from the result |
| `stopped` | The run ended before it reached its goal. The list shows the reason | See the next table |
| `cancelled` | Somebody [cancelled](#cancel-a-run) it. It can't resume | Start a new run that goes on with the work |

Never cancel a paused run to make it go on. Resume it.

| What you see | Cause | What to do |
| --- | --- | --- |
| `<checkout> has 1 uncommitted paths: commit or stash them first.` | A review loop needs a clean checkout | Commit or stash, then start again with a new key |
| `<checkout> belongs to run <run> (waiting)` | Another run works in this checkout | Let that run end, or use another worktree |
| `The next session would take what somebody else left there for its own.` | Somebody changed the checkout while the run waited. A session commits what it finds there | Take that work out, such as with `git stash --include-untracked` or on a branch of its own. Restore the branch and the commit from the message, then resume the run |
| `Move your work away, then run t3 workflow resume <run>` | Somebody changed the checkout beside a script of the run, or before or after its last CI. The error gives the file or the commit | Take the change out as in the row before, then resume the run. The last CI needs a clean checkout, so nobody can leave the change there |
| `If all of it belongs to the run, first run t3 workflow store set …` | The run stopped right after a session or a script. The checkout changed since, or its times leave a doubt. A script that went down with the machine leaves one too. The error gives the file, the commit, or the number of changes | Take changes of your own out as in the row before. Resume the run after that. If the rest comes from the run, the next error has a command that accepts it. Run it without another change, then resume the run. The command holds for the state that its error describes |
| `No stash can keep <path> in <checkout> and bring it back` | A run takes over a checkout with uncommitted work. Git would delete this part of it or couldn't restore it. The error gives the reason | Do what the error says, then resume the run. To keep a folder that took the place of a file with the work of the run, stage it with `git add --all <path>`. If the error says `commit what the index has`, run `git commit` before that |
| `Git ignores <path> in <checkout>, and a stash would take it` | The index has lost a file of the last commit, and you keep one of the same name that Git ignores, such as local settings | Move yours away, or commit the removal. Then resume the run |
| `Git ignored <paths> in <checkout>, and the rule for that has gone` | The work of an ended run had a new rule in `.gitignore`. A stash has that rule now, or somebody took back the merge with it, and Git shows the files again. The next stash would take them | Move the files away or give them a line in the file from the error, which holds for this repository alone. Then resume the run |
| `Nobody has ended the merge in <checkout>` | A run takes over a checkout in the middle of a merge, a cherry-pick, or a revert. Git goes to no other branch before its end | Resolve the conflicts and run `git add` on these files. Run one of the two commands from the error, then resume the run |
| `Git stashes nothing in <checkout> beside the conflicts in <path>` | The same during a rebase or after a `git stash apply` | Resolve the conflicts, run `git add` on these files, then resume the run |
| `Git would write over <path> in <checkout>, and has no copy of it` | The run goes to another commit, which has a file where you keep one that Git ignores | Move yours out of the checkout, then resume the run |
| `The last session in <checkout> left it on <branch> instead of <branch>` | A session switched the branch, and no other one can go on there | Switch back. If the commits on the other branch belong to the work, merge it. Then resume the run |
| `The run <run> left 1 uncommitted paths of <branch> in <checkout>, and that is on <branch>` | A session or a person switched the checkout of an ended epic. The new epic would miss that work | Switch to the first branch with the work, then resume the run. Without that work, run the command from the error first |
| `The run <run> left 1 uncommitted paths of <branch> in <checkout>, which is no worktree of the epic any more` | Somebody moved or removed the checkout of an ended epic | Move it back with `git worktree move`, then resume the run. Without that work, run the command from the error first |
| `<checkout> was not created by <creator>, so nothing in it changes` or `Another worktree took the place of <checkout>` | Somebody moved or removed the worktree of the run, and another one stands there. The run changes nothing in it | Move that one away and put the one of the run back with `git worktree move`, then resume the run |
| `<checkout> changed while a command waited for its turn` | Somebody changed the checkout or its branch while the run waited for another command there | Take the change out, or leave it if the run may take it over. Then resume the run |
| `Git was told to show no change of <path> in <checkout>, and it has one` | `git update-index` hides an edit of this file, and the next command of Git would delete the edit | Run the command from the error. Commit the edit or take it out, then resume the run |
| `<path> in <checkout> is gone, which the run <run> had left there without a commit` | Somebody took out a file after the end of that run, whose report still has it, or committed another version of it | Put the file back or commit it unchanged, then resume the run. Without the file, run the command from the error first |
| `The next session would get the request of <issue>, and <user>, who wrote in it, has left the list of trusted users since` | The issue gave the run its task, and the list changed while the run waited | Put the user back on the [list](connect.md#choose-trusted-users), then resume the run. Without their text, cancel the run. After that, the comment `/t3 resume {"task": "…"}` on the issue of an epic goes on with a task of your own, or `"goal"` for a program |
| `Somebody closed <issue>, which ends the work on it` | Somebody closed the issue of the run while it waited for you or while other sessions of it worked | Open the issue again and resume the run, or cancel it |
| `The origin of <checkout> was <repository> when the run began, and is <repository> now` | Somebody pointed the checkout to another repository, such as a fork, while the run waited | Give `origin` its old address with `git remote set-url origin <address>`, then resume the run |
| `GitHub does not say whether somebody closed <issue>` | GitHub gave no answer, or `gh` has lost its sign-in. The run begins nothing until it knows | Check `gh auth status`. After a short outage T3 repeats the step by itself. Otherwise resume the run |
| `Somebody wrote into <address> right before each of 6 edits of the run` | A person or a program edits this issue or pull request again and again. Its present text can lack their last words | Stop what writes there, then resume the run. It takes the last words from the history on GitHub |
| `Agent stop unconfirmed` after the agent returned a result | An interactive shell can keep the session busy | Run `t3 thread show <thread> --json --messages 0` and inspect `pendingBackgroundTasks`. If the agent left a shell open, ask it to exit that shell. Leave the stand running. Resume the run once the thread has no active turn or pending tasks. |
| A review runs for long, and its thread in T3 asks you to approve calls | In the profile of that Claude Code, the hook that permits reading didn't start. The review can't write meanwhile, and it ends after an hour | Read the error of the hook in the thread. Repair the profile, such as its shell or sandbox, cancel the run, and start again |
| `not passed: CI limit reached`, `review limit reached`, or `no progress` | The loop used up its limit or failed twice in the same way | [Continue the loop](review-loop.md#continue-a-run) |
| An epic ended `failed`, `stopped` or `cancelled` | The result or the reason names it | [Go on after an epic](epic.md#go-on-after-an-epic) |
| `The run's limit of milestones is reached.` | The program reached `milestones` from its input | [Go on with the program](program.md#go-on-with-a-program) |
| `"retired": true` in the JSON output, or `No workflow named program@61 is registered.` | The server restarted with a newer version of the workflow. This run can never go on | Start a new run that goes on with the work. Cancel a retired review loop first |

## Answer a question

A question tells you what to decide, why, and what each choice does. The run and the runs that started it wait
for your answer without a deadline.

1. List the open questions. Each entry gives the run, the name of the question, and its text.

   ```sh
   t3 workflow questions
   ```

2. Answer in T3, or send the choice from a terminal. Some choices need a reason.

   ```sh
   t3 workflow signal --run <run> --wait <name> '{"choice":"answer","reason":"Use CSV with a header."}'
   ```

   T3 answers `Delivered.`

To leave a question unanswered, withdraw it: `t3 workflow withdraw --run <run> --wait <name>`.

| Question | Its name | After you withdraw it |
| --- | --- | --- |
| The coder of a loop needs a decision | `owner-coder-<round>` | The next coder decides and reports the choice. One that a rule reserves for you stays undone |
| An architect needs a decision | `owner-<n>` in an epic, `owner-milestone-<n>` in a program | The architect decides and reports the choice. One that a rule reserves for you stays undone |
| A plan needs approval, or the architect and the reviewers disagree | `owner-<n>` in an epic, `owner-plan-<n>` in a program | The run builds the plan |
| Loops of an epic failed | `owner-<n>` | The epic goes on with the work so far |
| A milestone waits for your decision | `owner-merge-<n>` | The program ends without the merge |
| A session failed or gave no result | `<step>/stuck-<n>` | The run stops |

A question on a GitHub issue links to T3. A comment there answers nothing.

### A session failed

The question has the failure as its title, such as `Start failed` or `Session stopped`. Read the details in T3.
After a confirmed interruption the session starts once more without a question.

1. Open the thread of the failed step and check that it no longer works. A second session in the same checkout
   can damage the work of the first.
2. Fix the cause, such as a provider without a valid sign-in. If Engineering Principles refuses a page of the
   repository, commit a corrected page in the checkout of the run. At any other time leave that checkout alone.
3. Answer `again`. For the title `Result missing or invalid` the same thread submits its result
   once more. In every other case a new session goes on with the work.

## Read the reports

Reports never enter your chat. T3 keeps the reports of a run with a `thread` in its store, and the result of
every review loop and epic beside them.

```sh
t3 workflow store list "notifications/<thread>/"
t3 workflow store list "run-results/<run>"
```

## Cancel a run

Cancel the run that started the others. Its reason goes into the reports.

```sh
t3 workflow cancel <run> --reason "Wrong task"
```

T3 ends the sessions and every run it started. Leave the checkouts alone until the step `onEnd` of the run
says `completed`.

| Cancelled | What remains |
| --- | --- |
| Review loop | All its commits and uncommitted changes in the checkout |
| Epic | The branches `epic/<id>` and the pull requests. The epic closes the issues it made for its repositories as not planned |
| Program | All merged milestones and the branch of the current one. The program stops its stand |

When you cancel the build of a milestone alone, its program ends too.

## Find the work

The paths in this section start in T3's data directory: the value of `T3CODE_HOME`, or `.t3` in your home directory.

### Branches

| Work | Branch | Checkout |
| --- | --- | --- |
| Review loop | The branch you started it on | The checkout you started it in |
| Epic | `epic/<id>` in the platform and in each repository it works with | `worktrees/<repository>/epic-<id>` |
| Program | `program/<id>` in every repository | `worktrees/<repository>/program-<id>` |
| Milestone of a program with one repository | `milestone/<id>-m<n>`, with `-2` for the second attempt | The worktree of the program |
| Before and after pictures | `shots/<branch>/<run>` on GitHub | None |
| Evidence of QA | `qa/<id>/m<n>-<k>` on GitHub, in the platform repository | None |

When a run takes over an interrupted checkout, uncommitted work goes to a stash named `left on <branch>`. Apply it
with `git -c apply.whitespace=nowarn stash apply --index <stash>`, so no setting of yours changes its spaces. For a file that somebody took out of the index, Git can end with `already exists, no checkout`. The checkout has
everything then too. Files that Git ignores stay in the checkout. If the last commit still has a file of that name, the run waits until yours has moved or the removal has a commit.

Leave a checkout alone while its run still works, waits, or pauses. Other runs have to wait for its end too.
A passed epic with ready pull requests removes the worktrees it created, also with files that Git ignores there. You
can't restore these. A worktree stays if another repository in it has a commit that no branch of a remote contains, or other work of its own. It also
stays with files in the folder of a submodule that nobody has fetched. All other worktrees remain.

### Files

| Path under `workflow-files/<run>/` | Content |
| --- | --- |
| `ci/ci-<round>-<random>/ci.log` | Full CI of a round in a review loop |
| `ci/check-<round>-<n>-<random>/check.log` | Checks that the coder requested |
| `ci/<repository>/ci-final-<random>/ci.log` | Final CI of an epic or a program |
| `comparison/<round>/` | [Before and after pictures](review-loop.md#before-and-after) |
| `stand-<STAND_ID>/`, `state/<STAND_ID>/`, `evidence-<STAND_ID>/` | Output, state and evidence of a [stand](stand.md#find-output-and-evidence) |
| `scratch/` | Long briefs and other temporary files of the run. It removes them at its end, once no session can read them |

The run knows its temporary files by the records under `scratch/` in the store. A file that you put into that folder stays.
No workflow removes the other files. Delete the folder of a run once nothing continues from it.

### Store

List a prefix with `t3 workflow store list <prefix>`. Read these keys, but leave changes to the workflows.

| Key | Content |
| --- | --- |
| `run-results/<run>` | Result of a review loop or an epic |
| `notifications/<thread>/<run>/<step>` | Reports and copies of questions |
| `review-loop/runs/<run>` | What another run needs to continue a loop |
| `review-loop/hints/<hash>` | [Hints](review-loop.md#hints-between-runs) of a project |
| `epic/<id>/board` | Requests between the repositories of an epic |
| `epic/<run>/answers` | Your answers while the epic planned |
| `program/<id>/` | Name, issue and unfinished steps of a program |
| `inputs/<workflow>/<id>/<run> <issue>` | Input for `/t3 resume` |
| `stands/<run>/<STAND_ID>` | A stand that still needs its stop |
| `worktrees<path>` | Runs that reserve a checkout |
| `checkouts/<branch><path>` | How the last session or script of a run left a checkout |

The remaining prefixes hold data the workflows need to recover: `children/`, `started-by/`, `cancellation/`, `ci-proof/`,
`run-settings/`, `scripts/`, `stashes/`, `left/`, `setup/`, `background/`, `accepted/`, `closed/`, `origins/`, `scratch/`, `pulls/`, `records/`, `issue-beginnings/`, `texts/`, `edits/`, `closes/`, `comment-reads/`,
`program-stops/`, `github-starts/`, `github-stops/`, and `github-commands/`.

## Issues and pull requests

Give `issue` as a full address, such as `https://github.com/octocat/shop/issues/12`. `gh` works with the
account that ran `gh auth login` on the server.

- **Comments.** Each run marks its issues and comments with a hidden line. A repeated step finds them by that line and
  skips what exists. Leave these comments unedited: a run ignores an edited one.
- **Commits.** Every commit message of a session ends with `T3-Run: <workflow> <run>` and, for a run with an
  issue, `Refs: <issue>`.
- **Privacy.** Logs, local paths, and provider errors stay in T3. GitHub gets the kind of failure and a link to the run.
- **Failures.** When GitHub refuses a required push, comment or pull request, the run pauses at that step. A resume
  adds what still lacks. Without support for statuses or issue types in the repository, the run skips them.

## Limits

| Session or script | Time | Then |
| --- | --- | --- |
| Coder | 2 hours | The run [asks you](#a-session-failed) |
| Reviewer of a loop, architect, builder of an interface | 1 hour | The run asks you |
| Reviewer of a plan | 30 minutes | The run goes on if another reviewer answered, else asks you |
| Scout, reviewer of an interface | 30 minutes | The epic goes on and reports the gap |
| Reviewer of a completed goal | 30 minutes | The program stops with draft pull requests |
| QA | 1 hour | The milestone counts as not checked |
| Summary | 20 minutes | The report goes out without it |
| Full CI | [`CI_BUDGET_SECONDS`](connect.md) | CI counts as red |
| Check that a coder requested | 1 hour | The next coder sees it as timed out |
| Script of a stand or of a new worktree | 1 hour | See [the limits of a stand](stand.md#limits). A failed worktree script pauses the run |

A session that ends its turn without a result gets a reminder after 30 minutes in a review loop and
after 10 minutes elsewhere.

| Count | Most | Set it with |
| --- | --- | --- |
| Full CI runs of a loop | 15 | `ciCycles` |
| Reviews of a loop | 3 | `reviews` |
| Milestones from one start of a program | 10 | `milestones` |
| Reviews of a plan | 2 | |
| Turns of an epic's architect for a plan | 4, or 6 with plan reviews | |
| Turns of a program's architect for a milestone | 3, or 5 with plan reviews | |
| Rounds in which an epic settles open requests | 3 | |
| New builds of a milestone after its stand | 2 | |
| Milestones on the issue of a program | 100, the limit of GitHub for sub-issues | |
| Sessions of review loops on one server | 4 at a time | |
| CI runs on one server | 2 at a time | |
| Scouts, plan reviewers, or builders of interfaces in one epic | 4 at a time | |
