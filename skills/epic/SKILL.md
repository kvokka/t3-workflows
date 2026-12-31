---
name: epic
description: Use when the user asks to build a feature across repositories, or a large goal (a first product version, a product requirements document) milestone by milestone in one or more repositories, with the T3 workflows epic and program. Also use to follow or continue such a run, and to connect a repository to the /t3 commands on its GitHub issues or repair them.
---

# Start an epic or a program

The T3 workflow `epic` plans one feature, builds the interfaces between repositories first, and then runs a `review-loop` in each
repository. The workflow `program` builds a large goal in milestones. You start the run and report on it.
Leave the work itself to the run.

| The user gives | Start |
| --- | --- |
| One feature that spans repositories | `epic` |
| A goal that takes more than one feature | `program` |
| A task for one repository | The skill `review-loop` |

Read a guide before you answer a question about a workflow.

| Question | Guide |
| --- | --- |
| Plan, interfaces, input, and continuation of an epic | [Epic](https://github.com/kvokka/t3-workflows/blob/main/docs/epic.md) |
| Milestones, the user's part, and continuation of a program | [Program](https://github.com/kvokka/t3-workflows/blob/main/docs/program.md) |
| States of a run, questions, cancellation, and files | [Follow a run](https://github.com/kvokka/t3-workflows/blob/main/docs/follow.md) |
| Map of the repositories, goal file, and trusted users | [Connect a project](https://github.com/kvokka/t3-workflows/blob/main/docs/connect.md) |
| Scripts for QA and end-to-end tests | [Stand](https://github.com/kvokka/t3-workflows/blob/main/docs/stand.md) |
| Commands on issues and their webhooks | [Commands on issues](https://github.com/kvokka/t3-workflows/blob/main/docs/commands.md) |
| Models and languages | [Settings](https://github.com/kvokka/t3-workflows/blob/main/docs/settings.md) |

## Prepare the start

1. Find the main checkout of the platform repository, which contains `engineering/platform.toml`. For a program in one
   repository, use that one. The first line of `git worktree list` shows the main checkout. Use it as `project`.
2. Check it from that folder. Give `--base` if the run starts from another branch, and `--goal` for a program with a goal file.

   ```sh
   workflows="${T3CODE_WORKFLOWS:-${T3CODE_HOME:-$HOME/.t3}/workflows}"
   "$workflows/bin/check-project.mjs" --workflow epic
   "$workflows/bin/check-project.mjs" --workflow program --goal PRD.md
   ```

   If the file doesn't exist, ask the user where the workflows lie. Fix each `fail`, or tell the user what it needs. Agree on the names and paths of the repositories with the user before you write a map.
3. Tell the user from which commits the run starts and that uncommitted edits stay out of it.
4. Each repository needs a committed mise task `check` or a `ci` action. A program can use the mise tasks
   `stand:up` and `stand:down` or the actions `stack-up` and `stack-down`. Without a pair, tell the user that a
   milestone with QA or end-to-end tests will count as not checked.
   Wait for a request before you add such scripts.
5. Write down the work so that an architect without this conversation understands it.
   - For an epic, write the feature, the state the user wants, and the limits of the work to a file outside the repository.
   - For a program, commit the goal as a file such as `PRD.md`, or pass it as text.

   Show it to the user, unless they gave you this text or already told you to start.

## Start the run

Create a key with `bun -p 'crypto.randomUUID()'` and note it in this thread. After a lost reply, send the same command with the same key.
Use a new key for every other start.

```sh
t3 workflow start epic --key "<key>" \
  --input "$(jq -n --arg project "<main checkout>" --arg thread "$T3CODE_THREAD_ID" --rawfile task "<task file>" \
    '{$project, $thread, $task}')"

t3 workflow start program --key "<key>" \
  --input "$(jq -n --arg project "<main checkout>" --arg thread "$T3CODE_THREAD_ID" --arg goal "PRD.md" \
    '{$project, $thread, $goal}')"
```

When the user names an issue of the platform repository, pass the link to it as `issue`, such as
`https://github.com/octocat/shop/issues/7`. An epic then takes its task from the
issue, so leave out `task`. A program still needs `goal`. Without `issue`, a program opens one itself.

Leave out other input fields until the user asks for them, such as `"autoMerge": false` to look at each milestone.

Give the user the run ID. Tell them that questions appear in T3 under **Needs you**. End your turn without waiting for the run.

## Act on a run

Read the state with `t3 workflow show <run>` and look it up in [Follow a run](https://github.com/kvokka/t3-workflows/blob/main/docs/follow.md).

| Without asking | After the user's word |
| --- | --- |
| Show the user the open questions from `t3 workflow questions` | Answer or withdraw a question |
| Resume a `paused` run with `t3 workflow resume <run>` after you fix its cause | Cancel a run. Cancel the epic or program itself, never a run it started. |
| Read reports and results | Start a run that goes on with ended work |

After a cancellation, leave the worktrees alone until the step `onEnd` has completed.

## Go on with ended work

On an issue with [commands](https://github.com/kvokka/t3-workflows/blob/main/docs/commands.md), a comment `/t3 resume` from a trusted user goes on with an
ended epic or program. Otherwise start a new run with a new key.

- For a program, check it in the platform repository first. The branch `program/<id>` shows the ID.

  ```sh
  workflows="${T3CODE_WORKFLOWS:-${T3CODE_HOME:-$HOME/.t3}/workflows}"
  "$workflows/bin/check-project.mjs" --workflow program --goal PRD.md --program "<id>"
  ```

  If the line `program` asks for the issue, add `--issue` with the link to it. Add `--base` if the run gets one. The lines
  `commit` show where each repository goes on, which can differ from its checkout. Compare them and the kind of build with the
  request of the user, and stop at a `fail`. The run would refuse with the same words. Then pass `"program": "<id>"` with the same `project`, `goal`, `issue`, and other fields.
- For an epic, follow its guide.

Show the user the input first. If you can't find the original one, ask for the missing values. Never force a branch or close a
milestone by hand.

## Report the end

- Give the user the stored summary with the open work and the order of the pull requests to merge.
- The run leaves merging into the default branch to the user.
- Keep local paths, logs, and reports of sessions out of GitHub.
