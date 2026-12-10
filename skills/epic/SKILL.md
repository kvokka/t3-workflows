---
name: epic
description: Use when the user asks to build a feature across several repositories from their root repository, or a large goal (an MVP, a PRD) milestone by milestone, in several repositories or in one - the T3 workflows `epic` and `program` - or to start, follow or go on with such a run.
---

# epic and program

Two T3 workflows work across the repositories of one system, from its root repository. `epic`
(`~/.t3/workflows/epic.mjs`) builds one feature: an architect plans it from the root, the interfaces between the
repositories are built first, and each repository builds its part in its own run of `review-loop`. `program`
(`~/.t3/workflows/program.mjs`) builds a goal too large for one go, milestone by milestone: each milestone by an
epic, or, where the root is the only repository, by one run of `review-loop` with no epic between. When a milestone has something new for a user to see or do on the running system, a QA agent uses it once on
its stand, through the door a user goes through (a page, a command, a call), and the milestone is built again while
it is not what the task asks. `~/.t3/workflows/epic/README.md` and `~/.t3/workflows/program/README.md` describe them: read them before you
answer a question about how they work. You start the run; you do not do the work.

## Which one

| The user gives | Start |
|---|---|
| one feature, with the state they want | `epic` |
| a goal that takes several features (an MVP, a PRD, "build the product"), in several repositories or in one | `program` |
| a task for one repository | `review-loop` (its own skill) |

## Before you start

1. **The root** is the root checkout of the root repository, a T3 project: the first line of `git worktree list`.
2. **`epic.json`** at its root names the repositories: `{"repos": {"<name>": {"path": "<relative to the root>",
   "about": "<what it is>"}}}`. When it is missing, write it with the user: the names and paths are theirs to
   confirm. Every repository is a T3 project, and its `t3.json` has a script named `ci` (the full CI). A root
   that holds code an epic has to change (the stack scripts, a shared check) names itself there, as `root` with
   the path `.`: it then gets a task and a loop like the others. A program in a root that is the only repository
   needs no `epic.json`: do not write one there. Without it, or with one that names only `root`, a review loop of
   the root builds each milestone.
3. **The stand** of a program's milestone, and its QA, need the scripts `stack-up` and `stack-down` in the root's
   `t3.json`: the README says what they get and must print. They are read after the loops, so an epic whose task
   asks for them may write them, in the root named as above. Without `stack-up` by then a program has no stand, no
   QA and no end-to-end tests: tell the user so before you start a program, do not write the scripts unasked. An
   epic alone starts no system and writes no end-to-end test: a task that needs one on a live stand is a program,
   whose goal or issue asks for it. Its root needs a `ci` script too, for the loop that writes those tests; the
   optional `stack-build` and `stack-e2e` are in the README.
4. **Clean trees.** The work starts from the commit checked out in each repository (or from `base`, the same
   branch name in every repository): what is not committed stays out. Say where it starts.
5. **The task** (an epic) is the feature and the state the user wants, as they would check it, with what is out of
   scope: everything an architect with no access to this conversation needs. Write it to a file. Show it to the
   user and wait for their word only when the conversation has not settled it. **The goal** (a program) is that
   text, or the path of the file in the root that holds it.

## Start

The key is unique per run:

```sh
t3 workflow start epic --key "<slug>-$(date +%Y%m%d-%H%M)" \
  --input "$(jq -n --arg root "<root>" --arg thread "$T3CODE_THREAD_ID" --rawfile task <task file> \
    '{$root, $thread, $task}')"

t3 workflow start program --key "<slug>-$(date +%Y%m%d-%H%M)" \
  --input "$(jq -n --arg root "<root>" --arg thread "$T3CODE_THREAD_ID" --arg goal "<text or file>" \
    '{$root, $thread, $goal}')"
```

**From a GitHub issue.** When the user names an issue of the root repository, pass its URL
(`https://github.com/<owner>/<repo>/issues/<n>`) as `issue`, never `<owner>/<repo>#<n>`: `gh` reads no such form and the run
ends on it. The run
then shows on GitHub (the plan, a sub-issue per repository unless the root alone has a task, at the end the pushed branches and a pull request per
repository; for a program, a sub-issue per milestone, two short comments per milestone and draft pull requests
that grow with each merged milestone). The issues carry a type and a status where the organization has them. A program given no issue opens its own in the root repository. An epic needs no `task`
then: it takes the issue's title and body, so read the issue first and tell the user when it does not say the state
they want. A program still needs its `goal`. The root and its repositories must have one owner on GitHub, and `gh`
must be logged in.

```sh
t3 workflow start epic --key "<slug>-$(date +%Y%m%d-%H%M)" \
  --input "$(jq -n --arg root "<root>" --arg thread "$T3CODE_THREAD_ID" --arg issue "<issue URL>" \
    '{$root, $thread, $issue}')"
```

A program builds to the goal without stopping for the user: every milestone that passed goes into the program's
branches unasked, and only a milestone that did not pass, or a question no agent can settle, waits for them. Pass
`autoMerge: false` only when the user asks to see the milestones: they are then shown each one that passed and
gives them something to see or try, with its stand up and what it showed. The other fields of both inputs
(`approvePlan`, `rounds`, `base`, the models) are in the README: pass what the user asks for.

Give the user the run id. The run, the loops it starts and their questions are on the Workflows page of T3 ("Needs
you"); `t3 workflow show <run>` prints its steps. Do not wait for the run: it writes to this thread when it ends, a
program after every milestone.

## The end

Nothing is merged into the default branch. An epic leaves the branch `epic/<id>` in the root and in each
repository it changed, in worktrees under `~/.t3/worktrees/` (gone again once it passed and its branches are on
GitHub); a program leaves `program/<id>` in every repository, with one worktree each, where its milestones were built.
What the user writes in a comment on a program's issue reaches the architect of its next milestone.
The architect takes each word for what it is: a decision is recorded and holds from then on, a direction to the
program ("this first", "QA once more", "stop") is carried out and ends with it, and its note says which it took.
The summary the run sends names what is done, what stays open and the order to merge in: give it to the user.

An epic without `issue` pushes nothing either. With an issue, which a program always has where its root is on
GitHub, the branches that have commits are pushed and each has a pull
request (a draft unless the epic passed, or the program reached its goal), listed in a comment on the issue and in
the message the run sends. Merging them and closing the issue are the user's; only the one pull request of a
program that opened its issue itself and reached its goal closes that issue when merged.

A program that reached its limit of milestones, was stopped or cancelled, or lost a run to a restart of T3 goes on
with a new run that names it: `"program": "<id>"`, with the same `root` and `goal` and its `issue`. The user names a
program by its id or by its branch `program/<id>`; the id is not a run id, so `t3 workflow show` does not know it. A milestone that
was neither merged nor dropped is planned again by it, on its issue, and its build goes on with the work begun: the
commits of every attempt, the user's own on those branches too, and what a session had not committed. Given only the program's issue, take all of
it from there: the id from the marker `<!-- t3 program <id> -->` (in the body of an issue the program opened, in
every comment of its runs otherwise), the goal from the line "The goal:" of that body or from the user, and the root
from the T3 project of the issue's repository.

```sh
gh issue view <issue URL> --json body,comments --jq '.body, .comments[].body' | grep -om1 't3 program [0-9a-f]*'
```

```sh
t3 workflow start program --key "<slug>-$(date +%Y%m%d-%H%M)" \
  --input "$(jq -n --arg root "<root>" --arg thread "$T3CODE_THREAD_ID" --arg goal "<goal>" --arg issue "<issue URL>" \
    --arg program "<id>" '{$root, $thread, $goal, $issue, $program}')"
```

## A run that does not go on

A `paused` run waits on a step that failed; T3 runs it again by itself after 5, 20 and 80 minutes. Once its cause is
fixed, `t3 workflow resume <run>` runs that step again, and nothing else is lost: never cancel a paused run to make it
go on, since a cancelled run is never resumed.

To stop a program midway (the user wants a pause, the machine, a change of the workflows), cancel the run of `program`
itself, `t3 workflow cancel <run> --reason "<why>"`, never the epic's or a loop's and never the T3 process. Once the
user says so, go on with the program as above: it plans the milestone again and keeps its work. A milestone that its
stand failed waits with a question: when the user repaired the cause, on the machine or in commits on the milestone's
branch, the answer is `again`.

When T3 answers that the run's workflow version is not registered, its server
restarted after the workflow changed, and the run never goes on: for a program or its milestone's build, go on with
the program as above, and the new run ends what cannot go on, plans that milestone again on its issue and says so
there. It refuses while a build that the run waited for still works: wait for that build to end, or cancel it
(`t3 workflow cancel <run>`, the run the refusal names) when the user says so, then start again. For an epic of its own, tell the user, with the run id and T3's answer.
