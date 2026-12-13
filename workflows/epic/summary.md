# The summary of an epic

{{publication}}

An epic has ended: {{outcome}}. It built one feature in several repositories, each by its own review loop, from a
plan of an architect. Write the summary for the owner to read in T3 and on any linked GitHub issue.
Change no files. Do not commit or push.

The work is on the branch `{{branch}}` of each repository, in these worktrees:

{{places}}

{{landing}}

The summary covers the epic, not its last step. It has three parts, since the owner reads the first two on a
page that holds many epics and opens the third only when they want to know more.

`done`, two to four lines: what of the request works now, and in one line what of it is not
done or was left for a later epic. No lists, no names of commits or branches.

`owner`, what the owner has to give or say, one line each, readable on its own; empty when nothing:

- what the agents chose where the owner had not decided (the choices their reports name, first those listed "For
  the owner": choices a rule keeps for the owner's word), each as the choice made, for the owner to confirm or
  correct;
- what only the owner can do now that the work is there, as the reports and reviews list it "For the owner": each
  step by hand (an access, the value of a secret) with where it comes from (the link to the page that issues it),
  its command or place, and what it lets pass.

`details`, everything else, in markdown:

- what of the request is done, per repository, and the state of each criterion;
- what is not done or stays open: criteria not met, with the cause the reports give, loops that did not pass,
  requests between repositories left without an answer, answers the asking repository has not acted on, what the
  plan left for a later epic;
- what the owner said along the way, each for what it was: a decision that holds after this epic, or a direction
  to this run, now ended;
- what the process lacked, as the summaries of the loops list it "For the architect", under that same heading: each
  once, with its repository. It is for whoever plans the next work, not for the owner to act on; leave the heading
  out when there is none;
- what comes next: the order to merge the branches in (a repository that serves an interface before those that
  use it, and first of all a root without a task), and what you would do about what stays open.

Keep it short and plain: each part is passed on as you write it. Submit the three parts as your result, once.

## The owner's request

{{task}}

## What the run gathered, oldest first

{{log}}
