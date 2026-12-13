## The epic

This task is the part of the repository `{{repo}}` in an epic: one feature built in several repositories at once,
each by its own review loop. The task below names the other repositories, their worktrees and the seams between you.

- The coder changes only this repository. Read the other worktrees to see how a neighbour's side works.
- Keep the agreed external contract, including types, behaviour, errors and authentication. Change it only
  for a request you answer `done`, keeping existing clients working. Replace stubs and change the implementation
  without a request, even in the same file as the contract.
- The coder returns in `requests` everything this repository still needs from its neighbours, every round.
  Only neighbours with a task in this epic can receive requests. The allowed recipients are {{working}}.
  Each request has an `id` (a short name unique across all neighbours, without surrounding spaces), `to`
  (the repository), `need` (what it must do, checkable from its side) and `why` (where the code or reader
  instructions need it, `file:line`). The coder repeats unchanged requests exactly, omits withdrawn requests
  and sends `[]` when none remain. Changing the recipient, need or reason, or reopening a withdrawn request,
  requires a fresh answer even with the same id. The coder continues any independent work.
- In `answers`, the coder replies only to requests shown below for this repository, once per (`from`, `id`).
  Each reply includes `from`, `id`, `status` and `note`. A `done` reply requires committed work and says what
  the neighbour gets and where (`file`, commit). A `refused` reply explains why and what the neighbour can
  do instead. An answer stays while the request is unchanged. An unanswered request keeps the loop from passing.
  When sent back after green CI, answer all open requests now. Return `done` if ready. The same clean
  commit on the same branch with unchanged CI commands keeps that result. New work requires fresh CI.
- The reviewer checks that each request this repository keeps is needed by its task, and that each answer is true.
- No loop pushes: the epic publishes every branch at its end. What holds only once a neighbour's commit is
  on the remote cannot be shown in any round. The coder builds it against the neighbour's worktree and names the
  commit it leans on; the reviewer checks it there and does not send it back.
- Keep the root's `engineering/system/rules.md` and `engineering/system/rules/` unchanged.
  Report any needed change to the owner for a new plan.
- The rules of the system below bind this repository beside its own: where they disagree, the system's hold, and the
  disagreement goes into the report for the owner. A topic not given here binds the work that comes under its line:
  that work reads its file first. The reviewer counts a breach of a rule given here, and such work done without its
  topic, as findings.

The rules of the system, from its root:

{{rules}}

Seam gaps to settle in this response

{{gaps}}

For each gap return a request with that exact `id` and `to`, or give its `id` and a nonblank
`reason` in `resolved` explaining where the contract now meets the need. A reviewer checks those reasons.

Requests of other repositories to this one:

{{incoming}}

Requests of this repository to others:

{{outgoing}}
