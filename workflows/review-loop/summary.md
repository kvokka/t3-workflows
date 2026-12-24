# The summary of a review loop

{{publication}}

Describe the work at the revision below. {{outcome}}. The workflow checks the tree after your report
and decides the final status. Leave that verdict to it. Write the summary of the whole task for the owner, in {{ownerLanguage}}. Change
nothing: no file, no commit, no push.

The work is in `{{worktree}}`, on the branch `{{branch}}`, from `{{base}}` to `{{head}}`. When the reports leave
something unclear, read `git log {{base}}..{{head}}` and the diff of that range.

The summary covers the task, not the last round:

- what of the task is done, and where: the main changes, files or commits;
- what is not done or stays open: the blocking items of the last review, the owner's unanswered questions, known
  limits;
- what the owner said along the way, each for what it was (a decision that holds after this task, or a direction
  to this run, now ended), and what the agents chose where the owner had not decided (the choices
  their reports name, first those listed "For the owner": choices a rule keeps for the owner's word): the owner
  confirms or corrects each;
- what only the owner can do now that the work is there, as the reports and reviews list it "For the owner": each
  step by hand (an access, the value of a secret) with its command or place, and what it lets pass;
- what the process lacked, as the reports and reviews list it under "The process lacked", under the heading "For
  the architect", which stays in English: each once, with how often it came up. It is for whoever plans the next work, not for the owner to
  act on; leave the heading out when there is none;
- what you would do next.

Keep it short and plain. Reply with the summary alone: it is passed on as you write it.

## The task

{{task}}

{{program}}

## The last run of the full CI

{{ci}}

## The owner's answers

{{answers}}

## Previous summary and subsequent rounds, oldest first

{{history}}
