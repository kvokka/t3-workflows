---
name: epic
description: Use when the user asks to build a feature across several repositories from their root repository, or a large goal (an MVP, a PRD) milestone by milestone, in several repositories or in one - the T3 workflows `epic` and `program` - or to start, follow or go on with such a run; and to connect a repository to the `/t3` commands on its GitHub issues, or repair that when they do nothing.
---

# epic and program

The T3 workflows `epic` and `program` work across the repositories of one system, from its root repository. `epic`
(`~/.t3/workflows/epic.mjs`) builds one feature: an architect plans it from the root, the interfaces between the
repositories are built first, and each repository builds its part in its own run of `review-loop`. `program`
(`~/.t3/workflows/program.mjs`) builds a goal too large for one go, milestone by milestone: each milestone by an
epic, or, where the root is the only repository, by one run of `review-loop` with no epic between. When a milestone
has something new for a user to see or do on the running system, a QA agent uses it once on its stand, through the door
a user goes through, and the milestone is built again, twice at most, while it is not what the task asks.
`~/.t3/workflows/README.md` describes what they share, `epic/README.md` and `program/README.md` next to it each of them,
with its input: read them before you answer a question about how they work. You start the run; you do not do the work.

## Which one

| The user gives | Start |
|---|---|
| one feature, with the state they want | `epic` |
| a goal that takes several features (an MVP, a PRD, "build the product"), in several repositories or in one | `program` |
| a task for one repository | `review-loop` (its own skill) |

## Before you start

1. **The root** is the root checkout of the root repository, a T3 project: the first line of `git worktree list`.
2. **Check the launch commits** from that root. Follow `t3_project_list` on the launch host through
   the last page. Save the entries as a temporary JSON array outside the repositories, keeping only
   `workspaceRoot`, `archivedAt` and `deletedAt`. Pipe it to the check for the requested workflow.

   ```sh
   node ~/.t3/workflows/lib/project.mjs --launch epic --base feature --t3 < "$projects"
   node ~/.t3/workflows/lib/project.mjs --launch program --base HEAD --goal PRD.md --t3 < "$projects"
   ```

   Use the actual `base` (default `HEAD`) and the program's goal file when applicable. For a system
   with a shared overview, pass its repository names as `--system root,worker`. For a manual
   continuation add `--program <id>` and, on GitHub, `--issue <program issue URL>`. Keep the original
   `base` for new members. Check the route, paths and starting SHAs against the request. The launch
   check reads committed inputs even if another branch is checked out. Stop on a mismatch. For a
   missing registration give the owner the exact `t3 project add '<path>'` command there. Restore
   archived entries before starting. An epic needs a committed `epic.json` at the selected base.
   If it is missing, agree the names and paths with the user and prepare the
   [map](../project-bootstrap/SKILL.md#a-system-of-repositories) before retrying the check.
   A single-repository program needs no map.
3. **The stand** of a program's milestone, and its QA, need the scripts `stack-up` and `stack-down` in the root's
   `t3.json`: the README of `program` says what they get and must print. They are read after the loops, so a build
   whose task asks for them may write them, an epic's in the root named as above. Without `stack-up` by then a program
   has no stand, and a milestone that asks for QA or for end-to-end tests to run counts as not checked: tell the user
   so before you start a program, do not write the scripts unasked. An epic alone starts no system and writes no
   end-to-end test: a task that needs one on a live stand is a program, whose goal or issue asks for it. Its root needs
   a `ci` script too, for the loop that writes those tests; the optional `stack-build` and `stack-e2e` are in the
   README.
4. **Starting point.** Tell the user which commits will be used. Uncommitted edits stay out of a new run.
5. **The task** (an epic) is the feature and the state the user wants, as they would check it, with what is out of
   scope: everything an architect with no access to this conversation needs. Write it to a file. Show it to the
   user and wait for their word only when the conversation has not settled it. **The goal** (a program) is that
   text, or the path of the file in the root that holds it.

## Start

For each new start, including a manual continuation, run `node -p 'crypto.randomUUID()'` once.
Save the UUID in this thread before sending the request. Use it again only to resend that same request
with identical input, for example after a lost reply. Choose the command for the requested workflow.

```sh
t3 workflow start epic --key "<saved UUID>" \
  --input "$(jq -n --arg root "<root>" --arg thread "$T3CODE_THREAD_ID" --rawfile task "<task file>" \
    '{$root, $thread, $task}')"

t3 workflow start program --key "<saved UUID>" \
  --input "$(jq -n --arg root "<root>" --arg thread "$T3CODE_THREAD_ID" --arg goal "<text or file>" \
    '{$root, $thread, $goal}')"
```

**From a GitHub issue.** When the user names an issue of the root repository, pass its URL
(`https://github.com/<owner>/<repo>/issues/<n>`) as `issue`, never `<owner>/<repo>#<n>`: `gh` reads no such form and
the run ends on it. The run then shows on GitHub (the plan, a sub-issue per repository unless the root alone has a
task, at the end the pushed branches and a pull request per repository; for a program, a sub-issue and short comments
per milestone and draft pull requests that grow with each merged milestone). The issues carry a type and a status where
the organization has them. A program given no issue opens its own in the root repository. An epic needs no `task` then:
it takes the issue's title and body, so read the issue first and tell the user when it does not say the state they
want. A program still needs its `goal`. The root and its repositories must have one owner on GitHub, and `gh` must be
logged in.

```sh
t3 workflow start epic --key "<saved UUID>" \
  --input "$(jq -n --arg root "<root>" --arg thread "$T3CODE_THREAD_ID" --arg issue "<issue URL>" \
    '{$root, $thread, $issue}')"
```

A program merges passing milestones into its branches automatically. It asks the user about a failed build, a second
consecutive stand failure or a question no agent can settle. If `stack-build`, `stack-up` or `stack-e2e` exits 75
after a successful build, it asks immediately. Supply the missing prerequisite and choose `again` for the same
commits, or `stop` to leave the milestone unmerged. Pass `autoMerge: false` only when the user asks to see the milestones:
they are then shown each one that passed and gives them something to see or try, with its stand up and what it showed.
The other fields of both inputs (`approvePlan`, `ciCycles`, `reviews`, `base`, the models) are in their READMEs: pass what the user
asks for.

Give the user the run id and point them to Workflows in T3. Open questions appear under "Needs you".
Do not wait for the run. Explain that reports stay in T3 and never start a chat turn.
When following up, read `t3 workflow show <run>` and `t3 workflow store list "notifications/$T3CODE_THREAD_ID/" --json`.
Check `t3 workflow questions` for current decisions. Saved notices can include questions already answered.

## The end

Nothing is merged into the default branch. An epic leaves the branch `epic/<id>` in the root and in each
repository it changed. Workflow worktrees live under `$T3CODE_HOME/worktrees/` (default `~/.t3/worktrees/`).
A passed epic removes its own published worktrees. A program keeps a worktree on `program/<id>` in each repository.
What the user writes in a comment on a program's issue reaches the architect of its next milestone, except a command:
`/t3 program`, `/t3 epic`, `/t3 stop` (after the milestone), `/t3 stop!` (now) and `/t3 resume` (a program or an epic that
stopped or failed goes on) are carried out by the workflow
`github-comment` ("Commands on an issue" in `~/.t3/workflows/README.md`). When a command gets no 👀, or a repository is
to take commands, run `node ~/.t3/workflows/lib/connect-hooks.mjs`: it makes this T3 server the one that answers the
webhooks of the repositories in `lib/connected.mjs` there, whatever server did before, and says what is missing.
Only GitHub logins listed in `OWNERS` in `~/.t3/workflows/lib/connected.mjs` can give commands and direct the program.
An edited direction also needs a listed editor. The architect records lasting decisions and reports which
directions it followed. Comments from other members and collaborators supply information only.
When asked for the result, give the user the saved summary of what is done, what stays open and the order to merge in.
Include reviewed comparisons from the saved notice. Keep local paths out of GitHub.

An epic without `issue` pushes nothing either. With an issue, which a program always has where its root is on
GitHub, the branches that have commits are pushed and each has a pull
request (a draft unless the epic passed, or the program reached its goal), listed in a comment on the issue and in
the report saved in T3. Merging them and closing the issue are the user's; only the one pull request of a
program that opened its issue itself and reached its goal closes that issue when merged.

On a connected issue, use `/t3 resume` for a stopped or retired program or standalone epic. A new run restores
the saved goal or task, base, publishing and approval choices, full limits and explicit models. Leave unspecified
models to the current defaults. Change only settings the user asks to change, for example
`/t3 resume {"epic":{"approvePlan":true}}` on a program. Keep secrets out of comments. See "Settings on resume"
in `~/.t3/workflows/README.md` for the same SSH identity and GitHub account on a new T3.

A program waits for the accepted commits in every participating origin before closing a merged milestone.
Fix a failed push and resume the paused run. If recovery cannot verify a closed milestone, check its issue,
the listed SHAs and the corresponding `program/<id>` branches. Never force a branch or close it by hand
to advance the program.

To go on by hand, give `"program": "<id>"`, the same `root` and `goal`, the program's `issue` and all the
owner's settings. The user names a
program by its id or by its branch `program/<id>`; the id is not a run id, so `t3 workflow show` does not know it. A milestone that
was neither merged nor dropped is planned again by it, on its issue, and its build goes on with the work begun: the
commits of every attempt, the user's own on those branches too, and what a session had not committed.
The workflow passes saved loop answers and reports privately. Keep them out of issue comments.
Use a new key and supply the complete input. A manual start sets the settings for future resumes.
Do not substitute the issue body for an unknown goal. If the saved input cannot be recovered, tell the user
which settings are missing before starting.

## A run that does not go on

"What you see, and what to do" in `~/.t3/workflows/README.md` says what each state of a run is and what follows it
(paused, stuck, retired, a milestone not checked or not done, an end before the goal), and "Questions to the owner"
there what a question withdrawn unanswered leaves to the run. Read them, tell the user what you see, and then:

- **Without asking**: list what waits for the user (`t3 workflow questions`) and give it to them; resume a `paused` run
  once its cause is fixed (`t3 workflow resume <run>`). Never cancel a run to make it go on.
- **Only on the user's word**: answer a question, with the signal command in the saved notice, or withdraw it; `again`
  about a milestone means that the user repaired the cause. For a stuck session, keep diagnostics in T3.
  Verify the previous session has ended before a retry. Withdrawal stops that run.
- **Only on the user's word**: stop a program midway (a pause, the machine, a change of the workflows). Cancel the run
  of `program` itself, `t3 workflow cancel <run> --reason "<why>"`, never the epic's or a loop's and never the T3
  process. Leave the worktrees alone through cancellation cleanup, including the stand and end-to-end loops.
  Once the user says so, go on with the program as above.
- **A program that is retired, or whose milestone's build is**: go on with it as above. When the new run refuses
  because a build still works, wait for that build, or cancel the run the refusal names on the user's word.
- **An epic of its own** that ended, was cancelled or is retired: see "Going on after an epic" in
  `~/.t3/workflows/epic/README.md`. For a manual start put shared decisions in `begun.common` and private
  recovery details under each repository name in `begun.repos`, as text. Keep them out of `task`.
  Show the user what you would start and wait for their word.
