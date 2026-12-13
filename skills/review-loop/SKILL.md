---
name: review-loop
description: Use when the user asks to run, start or send a task to the review loop - the T3 workflow that takes a task through rounds of a coder, the project's full CI and a reviewer until a review passes - or to give an ended run more rounds.
---

# review-loop

The workflow `review-loop` (`~/.t3/workflows/review-loop.mjs`) gives the task to a coder with a goal.
Full CI runs outside the session. Only finished work with green CI on a clean commit goes to review.
The review passes when that commit stays clean and unchanged and the reviewer finds no blockers.
The score is informational. A fresh coder gets CI feedback or review findings.
The run works on the checked-out branch in this thread's worktree or project
checkout and saves its report in T3. It asks the owner for decisions that block the work.
`~/.t3/workflows/review-loop/README.md` describes it, `~/.t3/workflows/README.md` what to
do when a run does not go on. You start the run; you do not do the task.

## Where it runs

Read the project's checkout policy, including shared rules, before choosing a place. Check
`t3_worktree_status` and `git worktree list`. When changes require a linked worktree, use this thread's
linked worktree or hand the thread off to a new one as below. Never default to the main checkout
under that policy. Resolve an explicit conflict with the owner before starting.

| The user asks for | You |
|---|---|
| nothing about where | use this thread and a place allowed by the checkout policy |
| a new worktree for this thread | `t3_worktree_handoff` (only when this thread has none), last in your turn, with a `continuationPrompt` that starts the run |
| a new thread | `t3_thread_launch` with a new worktree: two threads in one tree get in each other's way |
| a new thread in this place | `t3_thread_launch` with `existing_worktree` (this thread's `worktreePath`) or `root`; this thread then leaves the tree alone |

A new worktree whose base the user does not name starts from the branch checked out here: `baseRef` that branch,
`startFromOrigin: false`, a new `branch` named after the task. Its work is meant to merge into the repository's default
branch (`git symbolic-ref --short refs/remotes/origin/HEAD`): say so in the task. Uncommitted edits stay behind: commit
what the task needs first.

A new thread gets in its `message` the order to start the run at once, then the whole task: `Use the skill review-loop
and start a run in this thread with the task below, as it stands; ask nothing.` Its agent passes its own
`$T3CODE_THREAD_ID` to identify the run and its notices. Give the user the new thread's `link`.

## Start a run

1. **The project** is the root checkout of the repository, as T3 has it registered: the first line of
   `git worktree list`, not a worktree you may be in.
2. **The place.** Pass the absolute path of the checked place as `worktree` to pin the selection.
   Tell the user the path and checked-out branch before you start. The tree must be
   clean: commit or stash first, with the user's consent. Leave that tree alone while the run works or is paused.
3. **The CI.** Read `git show HEAD:t3.json` in the checked place. Its working file must match the commit.
   When the commit has no `ci`, ask the user for the command of the full CI and offer to add it there:
   `{"scripts": [{"name": "ci", "command": "<command>"}]}`. A command given for this run only goes in the input
   as `"ci"`. The workflow stops the CI at the project's budget, `CI_BUDGET_SECONDS` of its environment (`[env]` of
   `mise.toml`), 300 seconds when it sets none, and a stopped CI is red: when the project's CI takes longer, say so
   to the user before you start, since the budget is theirs to raise.
   For a member with shared checks or hooks, run the [standalone member check](../project-bootstrap/gates.md#check-a-standalone-member)
   in the system root. Use `--member <checked place> --base <root ref>` and include `--ci <command>`
   for a one-off gate. Match the returned `project`, `worktree` and `memberHead` to the member you checked.
   Copy the returned `shared` object into the workflow input. The loop's own `base` is a member commit.
   A `continue` reuses a standalone selection unless you supply another verified pair.
   When continuing an epic's member loop independently, pass `shared` explicitly.
4. **The task** is everything a coder with no access to this conversation needs: the goal, the decisions already
   made, what is out of scope, how "done" is checked. Write it to a file. Show it to the user and wait for their
   word only when the conversation has not settled it: not when they gave the text, approved it, or said to start.
5. For each new start, including `continue`, run `node -p 'crypto.randomUUID()'` once. Save the UUID
   in this thread before sending the request. Use it again only to resend that same request with
   identical input, for example after a lost reply.

   ```sh
   t3 workflow start review-loop --key "<saved UUID>" \
     --input "$(jq -n --arg project "<project root>" --arg worktree "<checked place>" --arg thread "$T3CODE_THREAD_ID" --rawfile task "<task file>" \
       '{$project, $worktree, $thread, $task}')"
   ```

6. Give the user the run id. The run and its questions are on the Workflows page of T3 ("Needs you");
   `t3 workflow show <run>` prints its steps. Do not wait for the run. Explain that reports stay in T3
   and never start a chat turn. When following up, read `t3 workflow store list "notifications/$T3CODE_THREAD_ID/" --json`.
   Check `t3 workflow questions` for current decisions. Saved notices can include questions already answered.

## More rounds

A new run with `"continue": "<run id>"` takes over the ended run's task, reports, reviews, owner answers and base.
The coder gets the previous CI diagnostics, the last review and the latest handoff. The full history stays in
`review-loop/runs/<run id>` in the T3 store. The new run has fresh limits and must run its own CI.
If setup failed before `keep-setup` succeeded, continue the last run that saved a checkpoint.
If none did, start the original task again with its base. In either case, include any follow-up from the
owner that the checkpoint lacks.

With `continue`, a `task` adds the owner's follow-up. Leave it out for more rounds of the same task.
The previous run must have ended. If it is `paused`, fix the failed step and run `t3 workflow resume <run>`.
Cancel it and use `continue` only when T3 says its version is not registered.
Wait for cancellation cleanup before touching the tree. Recheck the checkout policy. If it now forbids the
original place, stop and report the conflict. Continue only in the original worktree on its original branch,
with HEAD descended from the saved base. A replacement `base` must be on the path from that base to HEAD.
Start from a clean tree. Get the user's consent before committing or stashing interrupted work.
`t3 workflow list --subject "$T3CODE_THREAD_ID"` lists the runs this thread started.
Generate and save a fresh UUID as in [Start a run](#start-a-run).

```sh
t3 workflow start review-loop --key "<saved UUID>" \
  --input "$(jq -n --arg project "<project root>" --arg worktree "<checked place>" --arg thread "$T3CODE_THREAD_ID" --arg continue "<run id>" \
    '{$project, $worktree, $thread, $continue}')"
```

Pass the optional fields the user requests. Use positive integers for `ciCycles` and `reviews`.
See “The input” in `~/.t3/workflows/review-loop/README.md` for defaults, `ci`, `base` and `summarizer`.

For a stuck session, keep the diagnostics inside T3. Only the user can approve `again` after checking
that the previous session has ended. Withdrawing the question stops the run.

## The end

The run ends when a review passes, the next check would exceed the CI or review limit, or the owner stops it. A
summarizer then writes one summary of the whole task: what is done, what stays open, what the owner decided, what
comes next. When asked for the result, give the user the saved report. Nothing is pushed or merged.
A passed run's private notice can include a reviewed comparison. Show it with the report. When asked to
publish, read `t3 workflow store list "run-results/<run id>" --json`. Use only `comparison` for captures.
Check its base and head against the proposed change. Inspect `before.<format>` and `after.<format>`
in `folder` for private material and check their SHA-256 hashes against `before` and `after`. Stop on
a mismatch. Publish just those files outside the change under project policy. Verify the committed
bytes and use links pinned to that commit, both product SHAs and the public description in the PR and
owner report. Keep the local paths and session reports private.
A cancelled run or a setup failure leaves only the reason.
