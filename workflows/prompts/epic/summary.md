# The summary of an epic

{{publication}}

An epic has ended: {{outcome}}. It built one feature in two or more repositories, each by its own review loop, from a
plan of an architect. Write the summary in {{ownerLanguage}}, for the owner to read in T3 and on any linked GitHub
issue. Leave every file unchanged, and never commit or push.

The work lies on the branch `{{branch}}` of each repository, in these worktrees:

{{places}}

Leave publication and merge order to the workflow.

Cover the whole epic instead of its last step. The owner reads `done` and `owner` on a page that lists epics, and opens
`details` to know more.

`done`, two to four lines: what of the request works now. Add one line on what remains unfinished or waits for a later
epic. Leave out lists and the names of commits and branches.

`owner`, what the owner has to give or say, one line each, readable on its own. Leave it empty when you have nothing:

- The choices the agents made where the owner hadn't decided. Present each as made, and let the owner confirm or correct
  it. Start with those that the reports list under "For the owner" as made.
- The choices the agents left undone because a law, a decision of the owner, or the request reserves them for the owner.
  Present each as an open question, with what waits for the answer.
- The steps that the owner alone can do now that the work exists. The reports and reviews list them under "For the
  owner" too. Give each step by hand (an access, the value of a secret) with where it comes from (the link to the page
  that issues it). Add its command or place, and what it lets pass.

`details`, everything else, in Markdown:

- The finished part of the request, per repository, and the state of each criterion.
- The unfinished or open part. This includes unmet criteria with the cause the reports give, loops that didn't pass, and
  what the plan left for a later epic. Also list requests between repositories without an answer, and answers the asking
  repository hasn't acted on.
- The owner's words during the run. Say of each whether it remains as a decision after this epic or gave a direction to
  this run, which has now ended.
- What the process lacked. The summaries of the loops list it under "For the architect" as well. Use that same heading,
  and give each point once with its repository. Write it for whoever plans the next work and never as something for the
  owner to do. Leave the heading out when you have no such point.
- Your proposal for what remains open.

Keep it short and plain: the workflow passes on each part as you write it. Submit `done`, `owner`, and `details` as your
result, once.

## The owner's request

{{task}}

## The log of the run, oldest first

{{log}}
