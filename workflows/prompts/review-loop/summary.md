# The summary of a review loop

{{publication}}

Describe the work at the revision below. {{outcome}}. The workflow checks the tree after your report and decides the
final status: leave that verdict to it. Change nothing: no file, no commit, no push.

The work is in `{{worktree}}`, on the branch `{{branch}}`, from `{{base}}` to `{{head}}`. When the reports leave
something unclear, read `git log {{base}}..{{head}}` and the diff of that range.

Submit `summary`, once, in {{ownerLanguage}}: the summary of the whole task for the owner, not of the last round.

- What of the task is done, and where: the main changes, files or commits.
- What is not done or stays open: blocking items of the last review, unanswered questions, known limits.
- What the owner said along the way, and what the agents chose where the owner had not decided, first the choices their
  reports list "For the owner", each to confirm or correct.
- What only the owner can do now: each step with its command or place, and what it lets pass.
- Under the heading "For the architect", which stays in English, what the process lacked by the reports, each once with
  how often it came up. Leave the heading out when there is nothing.
- What you would do next.

Keep it short and plain. It is passed on as you write it.

## The task

{{task}}

{{program}}

## The last run of the full CI

{{ci}}

## The owner's answers

{{answers}}

## Previous summary and subsequent rounds, oldest first

{{history}}
