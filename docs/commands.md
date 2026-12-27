---
type: Guide
title: Commands on issues
description: Start, stop, and resume an epic or a program with a comment on an issue, and connect a repository to these commands.
tags: [github, commands, webhooks, trust]
---

# Commands on issues

A trusted user can start and stop runs with a comment on a GitHub issue. Write the command as the whole comment.
[Connect the repository](connect-commands.md) once before the first command.

| Comment | Effect |
| --- | --- |
| `/t3 program` | Starts a [program](program.md) with the title and text of the issue as its goal |
| `/t3 epic` | Starts an [epic](epic.md) with the title and text of the issue as its task |
| `/t3 stop` | Ends a program after its present milestone. An epic goes on to its end. |
| `/t3 stop!` | Cancels the run on this issue and every run it started. `/t3 STOP` does the same. |
| `/t3 resume` | [Goes on](#resume-a-run) with what failed, stopped, or ended on this issue. `/t3 continue` does the same. |
| `/t3 resume {"reviews": 4}` | Goes on in a new run [with other values](#change-the-input) |

The workflow marks a command it accepts with 👀 and replies on the issue. It answers an unknown command, such as
`/t3 help`, with the list. Commands also work for an epic or a program that you started in T3 with this issue.

- GitHub can deliver a comment more than once. The workflow carries out each comment once.
- The workflow ignores an older command that arrives after a newer one.
- A closed issue takes no start and no `/t3 resume`. Open it again first.
- An issue takes one start at a time. While its run works, the reply to another start gives the ID of that run.
- Agents never see a `/t3` comment.

## Permission to command

The checkout in your settings has to belong to the repository of the comment. The workflow obeys the [trusted users](connect.md#choose-trusted-users) of the repository. It skips a comment from anybody else
without a reply. It also skips an edited comment and a comment on a pull request. Write a new comment instead of
correcting an old one.

To start an epic or a program, trusted users must also have written the title and the text of the issue. Every edit counts,
also one that a trusted user corrected later. Otherwise the reply says who wrote in the text, and the run doesn't start. Copy such a request into an issue of your own after you read it.

A command can wait between its steps, such as when GitHub fails to answer. Right before the workflow starts, stops, or
resumes something, and before it reacts or answers on the issue, it reads the list and the comment again. If you took the
writer off the list or detached the issue meanwhile, the command does nothing further. The report of what it had already done still
appears. Before each step toward a new run it also checks the people again who wrote the task. `/t3 resume` keeps the text that the run before
had. For this reason, those who wrote that text count, and not those who edited the issue later. The reply says whether the old
epic has ended by then. Give the task yourself in that case: `/t3 resume {"task": "…"}` for an epic, or `"goal"` for a program.
The file of another goal needs a commit on the branch `program/<id>`.

The workflow knows which run an issue belongs to by its own records. A copy of a marker such as `<!-- t3 program … -->`
in another issue has no effect. Neither has the key that you give a run in T3. You may
edit the text of an issue that a run opened. Your text stays until the run has a new plan for the issue. Keep the two hidden
lines `<!-- proof … -->` and `<!-- t3 … -->`, since a new server needs them. If you take one out, it stays out.

A command finds a program by the issue that this server keeps for it. Write it there, on the issue of a milestone, or on the
issue of a member. If you detach an issue from its parent, a command there has no effect on the program or the epic. If another program on this server has the same ID, `/t3 resume` starts nothing and says so.

A run adds the two lines right after it opens an issue. If they no longer fit beside a long text of yours, the run
pauses with `has no room for what the run has to add`. Your text stays. Shorten it, then resume the run with
`t3 workflow resume <run>`.

### Check an issue without proof

Before a run opens an issue, it looks for one from an earlier attempt. GitHub keeps the first text of each issue, and by
that text the run finds its own, also after you rewrote it. If the search has no clear result, the run pauses with an
error that gives the addresses to check.

`This T3 server cannot prove which issue a run made` means that an issue has the marker of the run and no proof.

1. Open each issue and choose **Edit**. The line stands at the end of the text, sometimes below one that starts with
   `<!-- begun`.
2. Take both lines out of each issue that a person or an agent opened. If a run of another server opened one, give this server
   [the key](connect-commands.md#keep-a-signed-and-sealed-copy) of that server in its settings.
3. Resume the run with `t3 workflow resume <run>`. A run keeps the settings from its start, so after a change of the
   key start a new one.

`This T3 server cannot tell whether a run made` has two causes, and the error says which one. In the first, somebody deleted
the first text from the history of an edited issue.

1. Open the issue. If a run opened it, delete it or keep it as a note of your own.
2. Run the command from the error. It starts with `t3 workflow store delete`. The run then opens a new issue.
3. Resume the run with `t3 workflow resume <run>`.

In the second, GitHub has an earlier number without an issue, a pull request, or a discussion. Perhaps somebody deleted the
issue of the run and left a copy. Perhaps they deleted an unrelated one.

1. Open the issue from the error and compare the time of its creation with the first attempt of the failed step. A copy came
   later.
2. If the run opened it, run the command that starts with `t3 workflow store set`. The run then keeps this issue.
3. If somebody copied it, delete it or take the two hidden lines out. Then run the command that starts with
   `t3 workflow store delete`. The run then opens a new issue.
4. Resume the run with `t3 workflow resume <run>`.

## Resume a run

The effect of `/t3 resume` depends on the state of the work.

| State | Effect |
| --- | --- |
| A failed step has paused the run or a run it started | The step runs again. |
| The run works or waits for an answer | The run goes on. For a program, the command takes back an earlier `/t3 stop`. |
| The program ended, or you cancelled it | A new run [goes on with the program](program.md) at the next open milestone. |
| The epic ended without passing, or you cancelled it | A new epic starts [with the work so far](epic.md). It closes the issues of the old one. |
| T3 no longer has the version of the run | A new run takes its place, as after an end. |
| The epic passed | None. The reply says that nothing remains to build. |
| A review loop ended | None. Start a [loop that continues it](review-loop.md) in T3. |

A command on the issue of a milestone applies to its whole program, and one on the issue of a member to its whole epic.
There you can repeat a failed step and stop the work. Start a replacement on the issue of the program or epic itself.

### Change the input

A new run takes over the input of the run before it. To change it, append a JSON object with the
[fields of the epic](epic.md) or the [fields of the program](program.md).

```text
/t3 resume {"approvePlan": true, "roles": {"coder": {"client": "claude", "model": "opus"}}}
```

Each field replaces the old value as a whole, so give every [role](settings.md#choose-roles-for-one-run) you want to choose.
A run that still works keeps its input and refuses a change.

| Workflow | Fields you can change |
| --- | --- |
| `program` | `goal`, `base`, `autoMerge`, `milestones` |
| `epic` | `task`, `base`, `push` |
| Both | `approvePlan`, `ciCycles`, `reviews`, `roles`, `planReviewers`, `seamReview` |

Everybody who can read the repository can read your comment. Keep passwords and private plans out of it.
