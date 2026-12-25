# The summary of a review loop

{{publication}}

Describe the work at the revision below. {{outcome}}. The workflow checks the tree after your report and decides the
final status: leave that verdict to it. Leave every file unchanged, and never commit or push.

The work lies in `{{worktree}}`, on the branch `{{branch}}`, from `{{base}}` to `{{head}}`. When the reports leave
something unclear, read `git log {{base}}..{{head}}` and the diff of that range.

Submit `summary`, once, in {{ownerLanguage}}: a summary of the whole task for the owner, beyond the last round. Cover:

- The finished part of the task, and where to find it: the main changes, files, or commits.
- The unfinished or open part, such as blocking items of the last review, unanswered questions, and known limits.
- What the owner said during the run.
- The choices the agents made where the owner hadn't decided. Present each as made, to confirm or correct. Start with
  those that the reports list under "For the owner" as made.
- The choices the agents left undone because a law, a decision of the owner, or the task reserves them for the owner.
  Present each as open, with what waits for it.
- The steps that the owner alone can do now. Give each with its command or place, and say what it lets pass.
- What the process lacked by the reports, under the heading "For the architect" in English. Give each once with how
  often it came up. Leave the heading out if the reports mention nothing of the kind.
- Your proposal for what to do next.

Keep it short and plain. The workflow passes it on as you write it.

## The task

{{task}}

{{program}}

## The last check run

{{ci}}

## The owner's answers

{{answers}}

## Previous summary and later rounds, oldest first

{{history}}
