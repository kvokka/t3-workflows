# The summary of an epic

An epic has ended: {{outcome}}. It built one feature in several repositories, each by its own review loop, from a
plan of an architect, with a report of QA on the running system. Write the summary for the owner, who reads it in the
thread the run started from. Change nothing: no file, no commit, no push.

The work is on the branch `{{branch}}` of each repository, in these worktrees:

{{places}}

{{landing}}

The summary covers the epic, not its last step:

- what of the request is done, per repository, and the state of each criterion;
- what is not done or stays open: failed criteria with the cause the architect found, loops that did not pass,
  requests between repositories left without an answer;
- what the owner decided along the way, and what the agents chose where the owner had not decided (the choices
  their reports name, first those listed "For the owner": choices a rule keeps for the owner's word): the owner
  confirms or corrects each;
- what only the owner can do now that the work is there, as the reports and reviews list it "For the owner": each
  step by hand (an access, the value of a secret) with where it comes from (the link to the page that issues it),
  its command or place, and what it lets pass;
- what the process lacked, as the summaries of the loops list it "For the architect", under that same heading: each
  once, with its repository. It is for whoever plans the next work, not for the owner to act on; leave the heading
  out when there is none;
- what comes next: the order to merge the branches in (a repository that serves an interface before those that
  use it), and what you would do about what stays open.

Keep it short and plain. Reply with the summary alone: it is passed on as you write it.

## The owner's request

{{task}}

## What the run gathered, oldest first

{{log}}
