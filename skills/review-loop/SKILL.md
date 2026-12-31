---
name: review-loop
description: Use when the user asks to run, start, or send a task to the review loop, the T3 workflow that takes a task in one repository through rounds of a coder, full CI, and a reviewer until a review passes. Also use to give an ended run more rounds.
---

# Start a review loop

The T3 workflow `review-loop` hands a task to a coder and runs the full CI of the project outside the session. An independent
reviewer then checks green work. You start the run and report on it. Leave the task itself to the run.

Read a guide before you answer a question about the workflow.

| Question | Guide |
| --- | --- |
| Rounds, limits, input fields, and results | [Review loop](https://github.com/kvokka/t3-workflows/blob/main/docs/review-loop.md) |
| States of a run, questions, cancellation, and files | [Follow a run](https://github.com/kvokka/t3-workflows/blob/main/docs/follow.md) |
| CI command and time limits of a project | [Connect a project](https://github.com/kvokka/t3-workflows/blob/main/docs/connect.md) |
| Models and languages | [Settings](https://github.com/kvokka/t3-workflows/blob/main/docs/settings.md) |

For a feature across repositories or a goal in milestones, use the skill `epic`.

## Choose the checkout

The run works in one folder, on the branch you find there. It needs that folder for itself.
Read the project's rules about worktrees first.

| The user asks for | Do this |
| --- | --- |
| Nothing about the place | Use the worktree of this thread, or the project checkout if the project's rules permit it. |
| A new worktree for this thread | Hand the thread off with `t3_worktree_handoff` as the last action of your turn. Let its `continuationPrompt` start the run. |
| A new thread | Call `t3_thread_launch` with a new worktree. Tell that thread to use this skill and start the run with the whole task. |

Start a new worktree from the branch checked out here, unless the user names another base.
Commit what the task needs first, since a new worktree lacks uncommitted edits.

## Start the run

1. Find the main checkout. The first line of `git worktree list` shows it. Use it as `project`.
2. Tell the user the folder and branch in which the run will work. If `git status --short` prints something there, ask the user
   whether to commit or stash it.
3. Run this check in that folder. Fix each `fail` in its output or explain it to the user. The user can tell you where the
   workflows lie if the file doesn't exist.

   ```sh
   "${T3CODE_WORKFLOWS:-${T3CODE_HOME:-$HOME/.t3}/workflows}/bin/check-project.mjs"
   ```

   Use the committed mise task `check` or the project's `ci` action. Never copy a list of checks into the input.
   If both lack a command, ask the user for the full check command before passing a standalone `ci` override.
4. Write the task to a file outside the repository. A coder without this conversation must understand it. Include the goal, the
   decisions made so far, the limits, and how to check the result. Show it to the user, unless they gave you this text or
   already told you to start.
5. Create a key and note it in this thread.

   ```sh
   bun -p 'crypto.randomUUID()'
   ```

6. Start the run with this key.

   ```sh
   t3 workflow start review-loop --key "<key>" \
     --input "$(jq -n --arg project "<main checkout>" --arg worktree "<folder>" --arg thread "$T3CODE_THREAD_ID" \
       --rawfile task "<task file>" '{$project, $worktree, $thread, $task}')"
   ```

   After a lost reply, send the same command with the same key. Use a new key for every other start.
7. Give the user the run ID. Tell them that questions appear in T3 under **Needs you**. End your turn without waiting for the run.

Leave out other input fields until the user asks for them.

## Continue an ended run

An ended run can go on with fresh limits. It keeps the task, the reports, and the answers of the user.

1. Check with `t3 workflow show <run>` that the run has ended. Resume a `paused` run with `t3 workflow resume <run>` after you
   fix its cause.
2. Check that its folder has no uncommitted changes and still uses the same branch.
3. Start a run with a new key and `continue` in place of the task. Add `task` for a follow-up from the user.

   ```sh
   t3 workflow start review-loop --key "<new key>" \
     --input "$(jq -n --arg project "<main checkout>" --arg worktree "<folder>" --arg thread "$T3CODE_THREAD_ID" \
       --arg continue "<run>" '{$project, $worktree, $thread, $continue}')"
   ```

## Report on a run

- List questions with `t3 workflow questions` and show them to the user. Wait for their word before you answer or withdraw one.
- After a session failed, make sure that its thread has stopped. Then ask the user whether to answer `again`.
- To stop a run, cancel it on the user's word. Wait for its step `onEnd` before you touch the folder.
- At the end, give the user the stored summary with the open work and their next steps.
- Show the approved pictures from before and after the change if the report links some. To publish them, take `comparison`
  from `t3 workflow store list "run-results/<run>" --json`. Compare its `base` and `head` with the change. Run `sha256sum`
  on the files in `folder` and compare the hashes with `before` and `after`. Stop at a difference. Commit the two files
  outside the change, and link them at that commit with the `description`.
- The run pushes and merges nothing. Do either when the user asks.
- Keep local paths, logs, and reports of sessions out of GitHub.
