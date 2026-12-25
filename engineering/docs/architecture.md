---
type: Guide
title: Architecture of the workflows
description: Find the module responsible for a behaviour, the imports it may use, and the state a run keeps.
tags: [architecture, modules, state]
---

# Architecture of the workflows

T3 Code executes the workflows. It journals each step and continues a run after a restart. Its pages show runs and
questions. This repository supplies the phases of the work, the briefs of the sessions, and the checks between them.

## The installed folder

An [installation](../../docs/install.md) copies `workflows/` whole and adds its production packages.

| In `workflows/` | Purpose |
| --- | --- |
| `*.mjs` | One entry per workflow. T3 loads the files at this level and ignores the folders beside them |
| `src/` | The modules that the entries assemble |
| `prompts/` | The Markdown briefs, one folder per workflow and `shared/` for the rules they have in common |
| `bin/` | Command-line tools in plain Node. The program also calls `usage.mjs` for its milestone report |
| `package.json`, `package-lock.json` | The packages an entry needs at run time |

Keep whatever a run reads inside this folder. Tests, checks, and guides stay outside, and the
[structure check](#modules) refuses an import of them.

## Modules

Each folder in `src/` has one responsibility. It can import from itself and from folders in earlier rows.

| Folder | Responsibility |
| --- | --- |
| `engine` | Steps with readable results, commands with limits and locks, a run's files, links, notices, pools, and versions |
| `git` | Git commands, the state of a checkout, and files at a commit |
| `settings` | The settings file, the roles, and the model of each new session |
| `project` | Input from a project: scripts, budgets, the map of repositories, the goal, and its use of Engineering Principles |
| `github` | Every `gh` call: issues, comments, markers, trust, questions, saved inputs, and pull requests |
| `runs` | Child runs, reservations of checkouts, worktrees, and results |
| `sessions` | Prompts, briefs, time limits, and recovery of a failed session |
| `evidence` | Before-and-after pairs and the publication of evidence |
| `ci` | The project's CI, the checks a coder requests, and the final gate |
| `hints` | Temporary hints between runs |
| `planning` | Reviews of a plan and the files that planning may commit |
| `loop` | Rounds of a review loop, the board of requests, and `continue` |
| `epic` | Scouts, the plan, seams, parallel loops, and delivery |
| `program` | Milestones, stands, QA, merges, completion, and recovery from GitHub |
| `commands` | The `/t3` commands on issues |

Run `mise run structure` to check the imports. `LAYERS` in [.dependency-cruiser.mjs](../../.dependency-cruiser.mjs)
lists them for each folder. The same file enforces these boundaries:

- Modules never import an entry or a tool. An entry chooses the modules and passes them their context.
- Tools in `bin/` avoid modules that need T3's globals `T3`, `Effect`, `Schema`, and `Option`.
- Production code can import the packages in `workflows/package.json` and no others.
- A new folder in `src/` needs its own line in `LAYERS`.

## The path of a run

```mermaid
flowchart TD
  program["program: one run per milestone"] -->|"several repositories"| epic
  program -->|"one repository"| loop
  epic["epic: plan, seams, loops"] -->|"one per repository"| loop
  loop["review-loop: coder, CI, reviewer"]
```

A review loop passes through the modules in this order:

1. `settings` reads the settings file in the first step. A run that starts another one hands its settings on.
2. `project/host.mjs` looks for the programs a run starts and for the Git name and email of its commits. It also tries a
   push where the run will push later. A child run skips this, since its parent has looked on the same machine.
3. `runs` waits until the parent has recorded the start. `loop/setup.mjs` then reserves and verifies the checkout.
4. `project` and `ci` read the CI command and the budgets. Engineering Principles confirms the presets if the machine
   has it.
5. For each round, `sessions` starts a new coder, and `loop/cycle.mjs` runs CI on the commit it left.
6. A green, clean commit goes to a new reviewer. Blocking findings start the next round.
7. `loop/end.mjs` asks for a summary and checks the tree again. It then stores the result for the parent.
8. `onEnd` in the entry verifies that the sessions stopped. It frees the checkout unless someone cancelled the run.

An epic plans first and builds the interfaces between repositories. It then starts one loop per repository in parallel
and settles their requests of each other. After the loops pass, it delivers the branches.

A program reads its history from GitHub and plans one milestone. An epic or a loop builds it. The program can check the
result on a stand before it merges the milestone into its own branches. Then it starts the run of the next milestone.

## Child runs and checkouts

A reply from T3 can get lost after the start of a child. A checkout can still have a writer after its run ends.
`runs/runs.mjs` and `runs/ownership.mjs` handle both cases:

1. The parent reserves the workflow and key of the child in the store, then starts it with that key.
2. A repeated start finds the same child by its key. The parent records the child's id.
3. The child waits for that record before it reserves a checkout. It takes its place behind the parent in the chain of
   holders.
4. The child stores its result. The parent accepts it from a run that ended as `completed`, or as `stopped` when the
   result says the same. A result of a cancelled run counts for nothing.
5. A cancelled parent cancels its children and waits for their cleanup. The next holder of the checkout verifies that
   cleanup.

A pool of T3 can't replace these reservations. It frees its slot when a run pauses. Scripts and Git writes also hold a
`flock` on the checkout, because a command can continue after its worker has stopped.

A worktree that a workflow creates has a `t3-workflow` file in its private Git directory with the creator and path.
A run removes a worktree or stashes its changes after it has read that proof.

## State

Git and GitHub keep what must last: commits, the roadmap, plans, and closing records. A program continues from them on a
new T3 server. T3's journal replays the steps of one run. Its store connects steps, runs, and workflows.

### Keys in the store of T3

List keys with `t3 workflow store list <prefix>`. `<run>` stands for a full run id and `<id>` for its first eight
characters. A program keeps the `<id>` of its first run. `<issue>` stands for the encoded address of an issue. The
workflows never delete a value marked *stays*.

| Key | Module | Value | Kept |
| --- | --- | --- | --- |
| `children/<workflow>/<key>` | `runs` | The reservation of a child and its run id | Until the parent has seen its end |
| `worktrees<path>` | `runs` | The chain of runs that hold a checkout | Until the last holder ends. A cancelled holder stays until the next one has checked its cleanup |
| `cancellation/<run>` | `runs` | `draining`, then `idle` | Stays |
| `run-results/<run>` | `runs` | The result of a loop or an epic | Stays |
| `review-loop/runs/<run>` | `loop` | The task, reports, answers, and position that `continue` takes over | Stays |
| `review-loop/hints/<hash>` | `hints` | The hints of one project | Until each hint expires |
| `review-loop/receipt/<run>` | `hints` | The last write of hints, to recognize a repeated one | Until the run ends |
| `review-loop/last-sweep` | `hints` | The time of the last search for expired hints | Stays |
| `epic/<id>/board` | `loop` | Requests between repositories and their answers | Stays |
| `epic/<run>/answers` | `epic` | The owner's answers during planning | Stays |
| `program/<id>/name`, `program/<id>/issue` | `program` | The title, the starting commit, and the issue of a program | Stays |
| `program/<id>/planning` | `planning` | The commits before planning started | Until the build of the milestone ends |
| `program/<id>/loops/<milestone>` | `program` | The run that made the branch for a loop's milestone | Stays |
| `program/<id>/closing` | `program` | An accepted milestone that GitHub doesn't show as closed yet | Until its issue closes |
| `program/<id>/owed/<milestone>` | `program` | Stand checks that a merged milestone still owes, without a sealed copy | Stays |
| `program-stops/<run>` | `program` | The latest stop of a chain, named by its first run | Stays |
| `stands/<run>/<stand>` | `program` | The commands and variables that stop a stand | Until `stack-down` exits with 0 |
| `ci-proof/<branch><path>` | `ci` | The commit and command of the last green CI on a program's branch | Until the next CI there |
| `pulls/<run>` | `github` | Pull requests that a run marks as ready | Until the run ends |
| `inputs/<workflow>/<id>/<run> <issue>` | `github` | The input a person started a run with | Stays |
| `comment-edits/<comment>` | `github` | The edit of a comment that the architect has read | Stays |
| `github-starts/<issue>`, `github-stops/<run>` | `commands` | A pending command and its stop | Until the command completes |
| `github-commands/<issue>` | `commands` | The number of the newest command | Stays |
| `notifications/<thread>/<run>/<step>` | `engine` | Reports and questions for the owner | Stays |

A hint has its own [lifetime](../../docs/review-loop.md).

### Pools and locks

| Limit | Applies to |
| --- | --- |
| Pool `loop-session`, 4 | Coders, reviewers, and summaries of all loops on a server |
| Pool `project-ci`, 2 | CI steps of all loops on a server |
| Lock files in `workflow-files/project-ci/`, 2 | Every logged CI command, including one still at work after its run ended |
| Pool `program-restart`, 1 | The comment that announces a restarted program |

A run gives its slot back before it asks the owner or waits for a child. `engine/slots.mjs` sets the limits for sessions
and CI.

### Files on the server

Each run has a folder `workflow-files/<run>/` in T3's data directory. `scratch/` holds long briefs and revision files.
The run deletes it at the end. CI logs, stand logs, and evidence stay for the owner and for a continuation. [Follow a
run](../../docs/follow.md) lists these places for the person who runs the workflows.
