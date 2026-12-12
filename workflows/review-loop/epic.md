## The epic

This task is the part of the repository `{{repo}}` in an epic: one feature built in several repositories at once,
each by its own review loop. The task below names the other repositories, their worktrees and the seams between you.

- You change only this repository. The worktrees of the others are yours to read, never to write: read there how
  a neighbour's side works instead of guessing it.
- A file of a seam (the interface the task lists as agreed) changes only for a request below that its repository
  answered `done`, and then compatibly: what a neighbour already builds on keeps working.
- What you need from another repository and cannot do without is a request. The coder returns in `requests` the
  whole list of what this repository still needs, every round. Give each request an `id` (a short name unique
  across all your neighbours, without surrounding spaces), `to` (the repository), `need` (what it must do, checkable from its side) and `why` (where your
  code or reader instructions need it, `file:line`). Repeat unchanged requests exactly. Leaving one out withdraws
  it. Send `[]` when none remain. Changing the recipient, need or reason, or reopening a withdrawn request, requires
  a fresh answer even with the same id. Go on with the work that does not depend on it.
- In `answers`, reply only to requests shown below for this repository, once per (`from`, `id`). Include `from`,
  `id`, `status` and `note`. Use `done` once the work is built and committed. Say what the neighbour gets and
  where (`file`, commit). For `refused`, give the reason and what the neighbour can do instead. An answer stays
  while the request is unchanged. An unanswered request keeps the loop from passing.
- The reviewer checks that each request this repository keeps is needed by its task, and that each answer is true.
- No loop pushes: the epic publishes every branch at its end. What holds only once a neighbour's commit is
  on the remote cannot be shown in any round. The coder builds it against the neighbour's worktree and names the
  commit it leans on; the reviewer checks it there and does not send it back.
- The rules of the system below bind this repository beside its own: where they disagree, the system's hold, and the
  disagreement goes into the report for the owner. A topic not given here binds the work that comes under its line:
  that work reads its file first. The reviewer counts a breach of a rule given here, and such work done without its
  topic, as findings.

The rules of the system, from its root:

{{rules}}

Requests of other repositories to this one:

{{incoming}}

Requests of this repository to others:

{{outgoing}}
