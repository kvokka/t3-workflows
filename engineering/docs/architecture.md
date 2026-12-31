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

T3 loads the workflows from the clone itself, which lies where [T3 looks for them](../../docs/install.md#install). An
installation adds the production packages.

| In the root | Purpose |
| --- | --- |
| `*.mjs` | One entry per workflow. T3 loads the files at this level and ignores the folders beside them |
| `src/` | The modules that the entries assemble |
| `prompts/` | The Markdown briefs, one folder per workflow and `shared/` for the rules they have in common |
| `bin/` | Command-line tools that [run on Bun](decisions.md#default-runtime-for-scripts). The program also calls `usage.mjs` for its milestone report |
| `package.json`, `bun.lock` | The packages an entry needs at run time, and those of the checks as `devDependencies` |

T3 takes each file in the root that ends in `.js`, `.mjs`, `.ts`, or `.mts` for a workflow, unless its name starts with a
dot. Keep every other script out of it. An entry never imports from `tests/`, and the [structure check](#modules) refuses it.

## Modules

Each folder in `src/` has one responsibility. It can import from itself and from folders in earlier rows.

| Folder | Responsibility |
| --- | --- |
| `engine` | Steps with readable results, commands with limits and locks, [what may show of their output](#credentials-of-the-server), a run's files, links, notices, pools, and versions |
| `git` | Git commands, the state of a checkout, files at a commit, and passing copies of one. Also [what a stash or a merge would delete](#work-that-git-would-delete), and the [lock for the worktrees of a repository](#worktrees-of-one-repository) |
| `settings` | The settings file, the roles, what each provider instance offers, and the model of each new session |
| `project` | Input from a project: scripts, budgets, the map of repositories, the goal, and its use of Engineering Principles. Also what the machine gives a run: programs, the profile of each client, the hooks that Codex runs, and the hook for reviews on Codex |
| `github` | Every `gh` call: issues, comments, markers, the [proof of authorship](#proof-of-authorship), trust, questions, saved inputs, and pull requests |
| `runs` | Child runs, reservations of checkouts, worktrees, results, and the clean-up at the end of a run |
| `sessions` | Prompts, briefs, time limits, recovery of a failed session, and [sessions without write access](#sessions-without-write-access) |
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
- Tools in `bin/` avoid modules that need T3's globals `T3`, `Effect`, `Schema`, and `Option`. The check lists the modules
  they can use.
- T3 loads the workflows in the Node it contains, so they don't import the modules of Bun.
- Production code can import the packages in the `dependencies` of `package.json` and no others.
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

1. `settings` reads the settings file in the first step and compares the roles with the catalogs of T3. An epic or a
   program keeps the result in the store for the runs it starts. A child doesn't read the file: `runs` waits until the
   parent has recorded the start, and `settings` then takes those of the parent.
2. `project/host.mjs` looks for the programs a run starts and for the Git name and email of its commits. It also tries a
   push where the run will push later, and the key that signs its comments. An epic or a program tries each repository of its map, since
   the plan can give any of them a task. A child run skips this, since its parent has looked on the same machine.
3. `loop/setup.mjs` reserves and verifies the checkout.
4. `project/scripts.mjs` resolves [project commands](../../docs/connect.md#give-a-project-its-checks) for the workflows and the project check.
   `project` and `ci` read the budgets. Engineering Principles confirms the presets if the machine
   has it. Without a usable command or budget at its commit, a new loop ends. A loop that continues another one tells
   its coder instead, since the one before can have stopped between two commits. Engineering Principles can refuse every session there.
   No coder can repair that, so the continued loop then waits for the commit of a person (`repaired` in `loop/setup.mjs`).
5. For each round, `sessions` starts a new coder, and `loop/cycle.mjs` runs CI on the commit it left. It first reads
   the command and the budgets there, and a broken one goes back to the next coder. Before each new
   session, and after each that commits, `sessions/brief.mjs` asks Engineering Principles about the preset again.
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
3. The child waits for that record before it reads the settings of the parent and reserves a checkout. It takes its
   place behind the parent in the chain of holders.
4. The child stores its result. The parent accepts it from a run that ended as `completed`, or as `stopped` when the
   result says the same. A result of a cancelled run counts for nothing.
5. A cancelled parent cancels its children and waits for their cleanup. The next holder of the checkout verifies that
   cleanup.

A person can give a run any key. A key that a workflow chooses contains the purpose of the run and ends in a random word, such as `1a2b3c4d/m4~6f0c…`. `engine/keys.mjs` makes these keys. The store gets the key before the start, together with the
run that starts it. Commands and recovery use this record to find the builds of a program with their loops. A stop
also finds the run of the next milestone by it. `starterOf` and `startedRuns` read the record. A command keeps its key in
its reservation of the issue.

A pool of T3 can't replace these reservations. It frees its slot when a run pauses. Scripts and Git writes also hold a
`flock` on the checkout, because a command can continue after its worker has stopped.

A worktree that a workflow creates has a `t3-workflow` file in its private Git directory with the creator and path.
Before a run changes such a worktree or starts a session that writes there, it reads that proof. The child of a run gets
the name of the creator as `lender` and checks the same proof. A worktree that a person lent has no such file, and the run
checks its repository and branch. Another clone in its place with the same branch, commit, and files gives the run all it
needs.

A session commits what it finds in its worktree, and days can pass before it starts. For this reason, `attempt` in
`sessions/brief.mjs` records the commit and the uncommitted paths after each session that writes. The next session
needs the same state, whichever run starts it. `tree` in `git/tree.mjs` tells one state from another by the content of the
files. After a failed attempt, `persist` accepts more:

| The attempt before | The next one accepts |
| --- | --- |
| Never started | New commits on the branch, by the person who mended the cause. They can contain a part of the uncommitted work, unchanged. The rest stays, also the text in the folder after a commit of the one in the index |
| Worked and gave no result | The state it left, also in the middle of a rebase of this branch. If its thread could still work at that time, the run looks for this state once the thread has stopped |

T3 runs the body of a workflow again after a pause, a restart, or a wait in a pool, and skips the steps with a result. Days
can lie between a look at the worktree and the next step. `engine/executions.mjs` gives each execution of a body a name, and the look stores it.
With another name and a session that T3 hasn't started yet, `lastLook` in the same module looks again. A question goes the same way: its notice
can stand in the journal since before a restart, and somebody can have closed the issue meanwhile. `stillWanted` looks at the issue until T3 has the question.

CI and the checks of a coder look in the step that runs them, and each check has a step. A script can wait for the lock of the
checkout or for a place in CI. After that wait, the run compares the checkout with what the step saw (`stillAt` in
`git/tree.mjs`) and then lets the shell go on. A script of a stand waits in the same way, and the run compares each
repository. `stillHere` in `runs/ownership.mjs` also checks who made the worktree. A shell that waits without its server ends
at its turn.

A script can leave another commit or branch there, and a stop can take its result. The next attempt then starts nothing, since the project can have
another script of that name there. `scriptOf` in `runs/runs.mjs` keeps the checkout from before the first attempt as `first`. With another
commit than that, or with unfinished work of the coder in it, the result counts as unstable. The work then goes back to the coder.
An attempt can also begin beside the file of one that a signal had stopped, and take that file away. It then ends in a clean checkout, though the
commit alone never passed. For this reason, the store has `stable` with the end of each attempt, and a step that runs again takes this word.

A run can end in any step, and the next one goes on in the same checkout. For this reason, the store has the last word on it
(`runs/checkouts.mjs`): one record for each branch that some work needs there, with a word for each repository. Somebody can put a checkout of another repository
there and return the first one later, and neither then loses the word about its own. A word gives the repository, the run, the state that this run knew last, and the
`writer`: the session or script that has had the checkout since then. The look right before a session or a script adds the writer. The look at
what it left takes that out again. A run also writes the record when it makes, borrows, or takes over a checkout. All this happens before T3 has
the result of the step, so a cancellation between two steps loses nothing. The journal can't give this state, since
`t3 workflow show` cuts a result after 8,000 characters. A state that a person gives to the run with a command becomes the record as well, so
the next run doesn't ask again.

The branch keeps two works in one checkout apart, such as an epic in a borrowed checkout and a later loop of its owner. The record has a
time. Work in a later stash named after the branch counts as present. A person can have changed the work before that stash. For this reason, a
recovery first writes the state it found into the record. Then it makes the stash, or its error has the command for one. For a loop of an earlier version,
`uncommittedBy` takes the state from what that one kept, or from its last look in the journal.

`takenOver` compares the checkout with this record. It first waits until no script has the lock of the checkout any more:

| The record has | Whoever goes on needs |
| --- | --- |
| No writer, or one that never began | The state in the record, without any change |
| A writer that began | No change after the end of that writer, as `afterCut` in `runs/ownership.mjs` finds it. Background work of a session counts as a later change, since its note went with the clean-up of its run |
| Another branch than the run needs, since a session switched | The branch, once a person has switched back. They decide which commits come along. The run needs its base below the head there, and the uncommitted work (`asLeftOn`) |

The next loop of an epic does this in its setup. The run that waited for a loop does it right after the end of that one, by `leftByChild`.
Otherwise an epic or a program could push the commit of a person as a draft. If nobody could tell what a failed coder
had left, the loop also does it before its summary. Also after a failed session of an interface, an
epic without a pass checks each worktree like this before it takes a commit for its result.

The steps that read the commit of an architect or of a side need the commit that its session left. A changed worktree pauses the
run until a person has moved the work away.

A look within five seconds after the end of a session or a script needs no more than this. Later, the run
finds out [who changed the checkout](#who-changed-a-checkout).

The short id of a program, and with it the tag, can occur twice. `reporters` in `program/issue.mjs` compares the issue of
a command, its parent, and the parent of that one with the issue each run reports to. That one stands in the input of
the run, or else in the store. GitHub gives the parents at that moment, so an issue that somebody detached leads nowhere,
whatever the store knows of it. The program's own issue counts from its creation, also before the store has its address.
`endStuck` leaves a run alone that reports to another issue. The tag comes before the first call of GitHub, since commands
must find the run also when GitHub fails.

`program/home.mjs` decides which issue a program can report to, for a run and for `check-project`. If the store has another
issue for the program, the run stops without the tag.

### Who changed a checkout

A run can stop right after a session or a script, before it has recorded what that left. T3 also holds a run that a failed
step has paused while another session of it still works. Days later a person can have changed something there. The run then needs to know when each of them ended:

| Work | Its end |
| --- | --- |
| Session | The end of its step in T3's journal or the last word of its thread, whichever came first, and five seconds more. T3 also moves the last word on for a pin or a new title. It counts alone once a look had found the thread still at work (`busyAfter`), since background work goes on after the step |
| Script | The time of the file `<trace>.ended`. The shell that holds the locks makes it right after the script, also when somebody killed the script or it reached its limit. `<trace>.begun` shows that it began. For CI, the trace lies beside the log, whose path the store gets before the shell starts. `traceOf` in `engine/exec.mjs` reads them |
| Setup of a new worktree | The end of its last script. The files `t3-setup` with the state before a script and the trace `t3-setup-script` lie in the private Git directory. Before the first script, the time of the file `t3-workflow` counts, which follows the hook of the project |

A newer change belongs to somebody else. `changedAfter` in `runs/ownership.mjs` looks for one after a session, after a script, and
after a loop that somebody cancelled. It asks these functions of `git/tree.mjs`:

- `newerPath` asks the file system about each uncommitted path and its folders. A folder that somebody moved keeps
  the times of its files. The files of a submodule have a repository of their own, so a changed submodule always counts as
  newer.
- `lost` looks for uncommitted work of the run that disappeared or changed. Git doesn't list such a path any more, so `tree`
  keeps the path beside the digest of each uncommitted file. The time of the file counts, that of the folder of a deleted
  one, or that of the index for staged work. A coder can take the output of CI away, and the run then asks nobody.
- `headAt` finds the commit where `HEAD` stood. The time of a commit says nothing of this, since a branch can move to an old
  one. Each move writes the file of the branch or of `HEAD`. With an older time on them, nothing has moved. If not, or where
  Git keeps the branches of all worktrees in shared files, its log of `HEAD` decides. It has to list its dates in order.

T3 can lose the result of the step after such an end, and the server can go before it. The shell of the script writes the exit
code into `.ended`, so the next attempt has it either way and doesn't run the script again. A script that a signal stopped runs again. A green one
does too if the server had gone before the look at its files, since a person can have taken some away.
This also holds for the last CI of an epic and of a program. The checkout still needs the state that the script left. CI that left a file there never
passes, whatever a person does with that file later.

The end of the machine also stops that shell, and the file doesn't appear. Every change since the start of the script can then
belong to somebody else.

This can blame the wrong change, such as a file beside a deleted one. On doubt, the run pauses with the change in its
error, before a script or a session can overwrite it. The person can move the work away. They can also say that it belongs to
the run, with a command that sets `accepted/<run>/<state>` in the store to `true`. `acceptanceOf` reads it. It takes `true` alone
for a yes, and that for this one state.

The last CI of an epic and of a program needs a clean checkout at the accepted commit, also in its next attempt. For this
reason, its error leaves that command out, and the change has to go. The architect of a program never gets this error, since a
session could remove the work of a person. It gets what CI itself left in a repository, with the failure of that CI.

The architect of a program also reads the worktrees of the other repositories. The run keeps the state of each as `beside` and
compares it before and after each session, like the worktree of the architect. What the architect changed or left uncommitted
goes back to it. Whatever came later waits for the person who made it.

The setup of a program can pause after it has made the branches. It keeps the first commit of each in `setup/<run>/began`. A
later attempt compares them, since a commit by a person would otherwise become the start of the program.

A person can also edit or delete a file that a session had left uncommitted. Git doesn't have its content, and nobody can move
anything back then. For this reason, `asLeft` also offers the command here, and the run goes on without that file. Without
that word it never does, since CI and a review would otherwise pass the commit without the lost work.

Nobody of a loop writes during a review, nor after its summary. A change at that time waits for the person who made it, too.

A run keeps the state of a checkout after each session and script. Every step that relies on the checkout first compares it
with that state, by `asRecorded` in `runs/ownership.mjs`, and goes on with what this gives. The rules for a branch, a base,
or a clean tree judge the work of the run itself and come after that. A coder that switches the branch ends its loop, an
architect gets its branch back, and neither turns into a question to a person. The tests `loop/anytime`, `epic/result`,
`program/anytime`, and `program/stand-anytime` change the checkout before each step of a run.

The run asks nobody about its own changes. The step of a script returns the state that the script left, also for the last CI of
an epic, and the next steps compare with this. An epic whose summary changed the platform ends as failed. A step that
changes a checkout can run a second time after a stop, and then goes on from the work of its first attempt. The tests
`loop/stopped`, `epic/result`, and `program/stopped` stop the server after each step and need the run to go on without a
person.

After a `drop`, everything that nobody committed in the worktrees of a milestone goes to the stash of its branch, also what a
person left there. The choice says so. Nothing of the milestone goes on, so no lost work can pass a review there.

Some errors wait for a person. The run has to pause there, because `t3 workflow resume` takes a paused run alone. `forPerson`
in `engine/step.mjs` marks such an error. With `asks`, `step.try` pauses the run at it, and at each error with advice. It returns all other failures. T3 doesn't
see such a failure, so `step.try` makes the second attempt of a read itself. An error of `withAdvice` says what the person can do.
`asLeft` turns it into a question with the id of the run, and `step` adds the advice to the failure that pauses the run. An
error of Git remains an ordinary failure, except for one in a folder that has gone.

The look after a session, a script, or the setup of a loop can also run twice. T3 loses its result if the server stops at that
moment. The store then has the state that the first look found, and the second one needs the same.

Steps also read files of a checkout. Somebody can change one of them right before that. The step would then keep their words for
the rest of the run, even if they took the change back. For this reason, the CI command, the budgets, and the commands of a stand
come from the commit that the run knows. A step also needs the working files for the pages of the plugin and for the choice of
hints. `whileThere` looks at the checkout after such a read. If it finds another state than the run left, the run pauses for the person.
`unlessMoved` looks after a failure alone, for a step whose script can change the checkout itself. `lookingAt` gives the read a state from before it.
A hint also ends with a change of the laws that the project takes from its platform (`sharedLaws` in `project/principles.mjs`). If the server has no copy of the platform, the newest commit there on GitHub decides.
The search for hints takes the changed paths from there, since a second look at the files could name others. It refuses a file that somebody
touched after that state. A hint of a session belongs to the commit that the session left or reviewed. If `HEAD` has moved since, the run
stores none. A session can also wait between the search and its start, while a hint ends or a person changes the cited file. The step
`<session>/hints` right before the start repeats the checks. `attempt` puts the hints that pass them into the brief, and the report of a
milestone counts these. The words of a person in a brief go the same way, as `<session>/words` (`leads` of `attempt`).

The scripts of a setup can overwrite each other's files. For this reason, `ready` in `runs/worktrees.mjs` looks before each of
them. It passes the state on to the shell, which compares once more after its wait for the lock. The setup goes on where
it knows every uncommitted path as its own. It doesn't look at ignored files, since a person can have to add one that a
script needs.

### Work that Git would delete

Git deletes a file it ignores, or a whole folder, without a word where it has to write a tracked file. `git/obstacles.mjs` looks for
such a place. `gitAfter` runs that check once the command has the lock of the checkout, right before it. With the
[lock of the registrations](#worktrees-of-one-repository) the check comes after that one too. It also compares the checkout with what the run
saw before the wait, since a command on another branch would change the work of somebody else. Another clone can have the same branch, commit, and files. For this
reason, `isStill` in `git/holders.mjs` also compares the creator and the repository. A recovery does the same right after its first look at the
checkout, before it notes anything. The error gives the path and the work for a person, and the run pauses until then.

| Before | What waits for a person |
| --- | --- |
| `git stash push` of uncommitted work (`shelve` in `program/places.mjs`) | Whatever Git ignores in the place of a tracked file or folder. Also what the stash doesn't take or can't bring back, see below |
| `git switch` and a fast-forward | Whatever Git has no copy of where they write. They refuse a file themselves, but not what lies in the folder of a submodule that becomes a file. With `submodule.recurse`, they also write over what a submodule ignores |
| `git merge` of a new plan into the branch of a milestone (`program/build.mjs`) | The same, by the tree that `git merge-tree` gives. A real merge doesn't keep to `--no-overwrite-ignore` |
| `git worktree remove` after an epic (`runs/worktrees.mjs`) | Another repository, unless branches of its remotes contain each commit and it has nothing else of its own. It can lie in a folder that Git ignores or whose files it tracks. Anybody can create a tag, so tags don't count. Also files in the folder of a submodule that nobody has fetched. The worktree then stays, and the report names it. All other files that Git ignores go |

Git gives a branch to one checkout at a time. During a rebase or a bisection, Git keeps the branch for that checkout, whose `HEAD` leaves the
branch meanwhile. `heldFrom` in `git/holders.mjs` asks Git with the dry run of a fetch. The preflight and the recovery of a program begin with
this look, as each switch to the program's branch does. The error has the path of the checkout and the command that ends the work there.

A stash can't bring back these:

- Another repository, and a submodule with any change but its removal. Git doesn't stash the removal alone. A person commits such a change,
  since a submodule that moves away loses its index
- A file with a conflict. The run also waits for the end of a merge, since Git goes to no other branch before that
- A folder in the place of a file that the index still has, unless a person stages its files. Also a link in the place of a folder
- A new file that the index has and the folder no longer
- A file that Git ignores under the name of a tracked one, once the index has lost that. The run waits before Git reads it, since the stash would take it
- A file whose content changes on the way into Git and back, such as by a filter. The check makes that way with a copy in the private Git directory, on the same file system.
  This copy has a [record](#private-files-of-a-run) like the other files of a run. The check leaves alone what others keep there.
  An uncommitted `.gitattributes` beside other files leaves the way open, so it waits too

A switch and a merge leave the folder of a submodule at its old commit, and Git shows that as a change. `takeAlong` in `runs/worktrees.mjs` then updates each
one that somebody has fetched there and that has no other change. If a submodule lacks its new commit, `takeAlong` fetches that commit. If no branch has
the old one, `takeAlong` keeps it under `refs/t3-workflows/` when a commit of the repository names it. Otherwise the run waits for a person to keep it. It also waits for the end of a rebase in the submodule and for a clean one. A list in the private Git directory names the submodules until all have moved, so a merge or a drop goes on
after a stop. The option `--recurse-submodules` breaks a linked worktree. Git leaves the folder of a new submodule there on another branch too,
and a person moves it away.

Each of these commands also waits for an edit that `git update-index --assume-unchanged` or `--skip-worktree` hides from the status, where it
wouldn't keep that.

A stash fails with a file that `git add --intent-to-add` put into the index. The check takes it out, and the stash has it as an untracked file. If Git
ignores the file, it stays in the folder.
Out of the index and still in the folder, a file comes back as well, though `git stash apply --index` then ends with the error
`already exists, no checkout`.

A stash can take a `.gitignore` with a new rule. Git then shows the files that this rule hid, such as local settings, and another stash would take them.
For this reason, the record keeps their paths as `ignored`, and the next recovery waits while Git shows one (`ignoredBefore` in `runs/checkouts.mjs`).
A person who takes back a merge or a cherry-pick by the advice of an error can take out such a rule as well. `askingAway` adds the paths before that.

A run also takes work over after a cancellation. Somebody can have taken out a file that a session had left there, while the report of
that session still has it. `beforeTaking` in `program/left.mjs` compares with the last word on the checkout, and the run waits for that file.
A later commit on the branch that needs the work or a stash can have it, even if another commit takes it back. `keptWork` in `git/work.mjs` accepts
the same text and mode alone, by the digest that `tree` keeps. The checks before a stash can tell a person to take something out themselves.
The record then has that path in `away`, and nobody asks where it went. Where the index and the folder had two texts, it needs both. The look at a checkout shows a renamed file as a new one and a removed one.
Other changes of a person go into the stash with the rest. `/t3 resume` also waits if somebody has switched the checkout to another branch, or
moved it, while it had uncommitted work. `strayed` in `runs/checkouts.mjs` finds these by the repository in the record, since each repository of
an epic can have a branch and a stash of that name. The wait ends once commits on the branch or a stash contain that work.

### Worktrees of one repository

Git keeps a registration for each linked worktree of a repository. `git worktree add`, `list`, `switch`, and `fetch` read every
registration and fail beside a change to another one. For this reason, `git/registry.mjs` puts a `flock` on the common Git
directory. A change gets the lock alone, and commands that read share it. All runs and `check-project` take part. Use `worktreesIn` for the list and
`gitRegistering` for every other such command. The tests refuse one without the lock.

### Proof of authorship

Every agent on the machine writes to GitHub with the account of the workflows, and anybody can copy a marker.
`github/proven.mjs` contains the rule for both a run and `check-project`. `program/milestones.mjs` does the same for the history of a program's milestones.

| Text | A run wrote it when |
| --- | --- |
| Comment | The store has the request that brought it. Without the store, the key of the settings signed the text for that issue, and the present account of the server wrote it. [More](#comments) |
| Issue | The store has the marker that the run gave it, or the key signed that marker for that issue. People may edit the rest of the text. The history of a program stops at a milestone without this proof. |
| Issue whose creation lost its reply | No older issue began with the random word that the store got before the creation, and GitHub can account for each number before it. GitHub keeps the text of the creation in the history of an edited issue. The run removes the word with its first edit and leaves what people changed. |

Nobody can know the word before the issue appears, so each copy has a higher number. Beside the word, the store keeps the
highest number from before the creation. The run reads the first text of edited issues with a higher number alone. Somebody
can also delete the original and leave a copy. For this reason, the run asks GitHub for each number between the start of the
creation and the issue it found. An issue, a pull request, or a discussion can have it.

An issue can have the marker and none of these proofs, as a copy or after the loss of the store. Somebody can also
have deleted the first text from the history, or an earlier issue. `pendingIssue` then
refuses to choose. The run leaves the issues alone, and its error names them for a person to check.

#### Comments

`github/said.mjs` has the rule for comments. A run puts a random word into each request, in a hidden line before the marker:
`<!-- said <word> <after> <turn> -->`. This makes the text of a request unlike any other. The store gets its digest before the
request goes out. A comment with this text shows that GitHub has carried out the request, and every copy comes later.

The first comment with the text of a request belongs to it. The store keeps the address from the first look that finds it. A
command or another run can look first. If two looks find different comments, the earlier comment decides. From then on, a copy
takes the place of no comment that somebody edited or deleted.

A person can remove the first text of an edited comment from its history. Nobody knows then whether a run wrote it. This leaves a
doubt for each request without an address. The run then ignores later comments for that request and says it again. It doesn't
take a doubt for a proof of anything.

A session of a program can wait for days after the step that read the comments. Right before each such session, `withdrawnFrom` in
`github/comments.mjs` asks GitHub again. The words of a person who has left the list, or of a deleted comment, then
stay out of the brief. A later read finds them if the person comes back. A comment doesn't get a receipt before a brief of the architect has had it.

An issue can also give an epic its task or a program its goal. A session without that text has nothing to do. For this reason, `requested` in
`github/issues.mjs` looks at the list right before such a session, as the step `<session>/writers`. The run waits if somebody who wrote the text has left.
It keeps the text and the names of these people (`writers` in the input) from its start, and a later edit of the issue changes neither. A task in the command `/t3 resume` belongs to the writer of that command.

GitHub doesn't show where an account deleted its own comment. If nobody has looked before that, a copy stands for the original.
It has the same words and doesn't change the order.

The numbers in the line give this order. `after` stands for the newest comment before the first request for the same marker,
and `turn` counts those that had the same one. The store gives each turn once. Two T3 servers can give the same one, and the
marker decides then. All this remains when a run says something again. The signature covers it, so a new T3 knows the order too.

An attempt of an epic or a program has the place of its first word, also after a deletion of that comment. GitHub can carry out a
request late, and a run repeats a comment that a person deleted. In each case, a command finds the newest start.

A person can sign `gh` in with another account at any moment. For this reason, `signedIn` in `github/gh.mjs` takes the token
once for a look and the write that follows from it. The store then has the account that wrote.

`comment`, `subIssue`, and the other functions that write take the id of the run. They sign with the key from the settings
of that run, which the store keeps until its end.

### Changes by people during a step

When T3 stops between an effect and the entry in its journal, the step runs again. By then a person can have edited
the text, or opened a closed issue again. `github/texts.mjs` sends the title and the text of an issue or a pull request once.
Other words of the run go out again. When the reply to such a request gets lost, the history on GitHub shows whether
the request arrived. `close` in `github/issues.mjs` stores how often people had opened the issue again before its comment.
After one more reopening, a repeated close leaves the issue open. It counts them once more right before it closes. `adviseReopening` notes that the run asked a person to
open it again. The next close then counts as the first one. `subIssue` in the same module attaches the issue of a task to its parent once. GitHub counts the
parents that an issue has had, also after a person has detached it. With one in that count, a repeated step leaves the issue without a parent. The
step fails until GitHub answers, and leaves the issue alone.

GitHub and an origin can fail for a moment, such as with the status 503. `engine/network.mjs` then sends a command that doesn't write
up to two more times. The function of a write looks whether that has arrived, and else sends it once more. In a longer outage the step fails.
GitHub can lose the answer to the creation of a pull request. If the branch then has a newer one than before, that counts as the one of the run, also once somebody has closed it.
On a server without a record of the branch, each one of that branch counts.
The run also keeps one that a person has merged at the accepted commit.

A person can close the issue of a run, which ends that run. `isClosed` in `github/issues.mjs` looks before each phase of the work and ends the run there. A step
can wait for a person after that look, and its next attempt would go on with the work. For this reason, `watchIssue` registers the issue for the execution, and
each session, start of another run, script, question, and publication begins with `wanted` (`engine/executions.mjs`). Each push and each repeated request does the same. A script can wait an hour for its turn, and looks after that (`inTurn`). `wanted` pauses the step until somebody opens the issue again. `launch` hands the
issue to the runs that this one starts, as `parent.issue`. Each push also compares the origin of its checkout with the one at the start of the run (`checkOrigin` in `project/host.mjs`).
While GitHub can't answer, the step fails and
T3 repeats it. A run that has seen the issue closed waits for an answer that shows it open, also after a restart. An issue that somebody deleted or moved doesn't
stop the run.

Before each push of a plan or a milestone, a program takes its ready pull requests back to draft (`draftsAgain` in `github/pulls.mjs`).
A push that goes out again after a fault does this once more, since a person can have made one ready meanwhile. If GitHub refuses that, the
commit stays here. A question about the next plan already pushes that plan.

GitHub replaces a text whatever it has become since the run read it. `amend` changes a part of a text and leaves the rest to
people. It adds the hidden lines to a new issue. In a pull request that goes back to draft, it replaces the line
that closes an issue. The new line has a hidden comment, so nobody can take it for the words of a person. The store gets each
edit before it goes out, with the account that sends it. By this record the run finds its own edits in the history, also after a
stop and under another account. It then puts back the words that came between. The words of people stay as they wrote them
where the change doesn't fit, or where a program writes again after each edit. Somebody can also write right before each
edit. After six edits the run then stops with an error and keeps the record. The next attempt puts their last words back. After the creation of an issue, the run writes there again when it
has new words. A hidden line that somebody took out stays out, since the store knows the address.

After somebody deletes an issue or moves it to another repository, the GraphQL API of GitHub doesn't find its old address.
A task then gets a new issue. The store keeps the address of each issue of a task. The search for a pending one begins behind their numbers. Before a run opens another one, it asks
GitHub for each of them, and so does `check-project`. By the address of an issue, GitHub also gives a pull request, which `resource`
refuses.

### Credentials of the server

The environment of the T3 server can have tokens, and the programs that a run starts inherit it. A program can print what it
got. Its words go on to the page of the run, a session, or GitHub. `engine/secrets.mjs` knows a credential by the name of its variable:

| Program | What it gets | What shows of its output |
| --- | --- | --- |
| A script of the project | The environment without credentials. `stack-build` also gets the token of GitHub | Everything but that token. What it prints goes into files without a name, which leave the disk with the last process that has them open. The shell of the script writes the clean text, also after the end of the server. If that fails, the run reports the loss of the text |
| `gh` | The variables for a token of GitHub and no other credential, or the one token that `signedIn` took | Everything but the tokens, in results and in errors |
| Git, `t3`, the clients, and the others | The environment of the server | The run parses their data without a change. What goes on to a person or a session passes `forPeople`, which removes the credentials. So do the names of changed files before they reach the store |

## Sessions without write access

Reviews and scouts judge work and never change it. `sessions/reading.mjs` enforces this for a session and its helpers:

1. The session works in a detached worktree at the commit it judges, under `scratch/reading/` in the files of the run. The
   checkout can move on, and no branch gets an edit made in the copy. The reason of the worktree's lock contains its path and a
   random word. The file `t3-workflow` in Git's registration has the same word and the identity of the folder. The store has
   the path, the word, and the repository from before the copy exists. By these, `git/snapshot.mjs` removes this copy alone,
   also after an interruption. A worktree or folder of others at that place stays, and so does a copy that somebody moved.
   Git writes the new place into the registration, where the run finds it also without the drive. It doesn't notice a move
   with `mv`, so such a copy keeps its files and loses its registration. A copy that this user can't read stays as well, and
   other reviews go on.
2. A hook of the client calls `bin/read-only.mjs` before each use of a tool. `sessions/reading-rules.mjs` lists the tools and
   shell commands that read. The hook refuses everything else at once. T3 has no mode for this. Its restricted modes wait
   for a person, and the sandbox of a client needs user namespaces, which containers can refuse.
3. Claude Code reads the hook from the settings in the copy. Codex takes hooks from a person alone, so `project/reader.mjs` looks
   for the hook in each Codex profile and tries it. Without it, a run ends before its first session.
4. The next step waits until the thread, with its helpers and background tasks, has stopped. It then removes the copy. The
   [end of the run](#private-files-of-a-run) removes those that remain. Each new copy also removes registrations of copies
   that lost their folder a day ago or more.

## State

Git and GitHub keep what must last: commits, the roadmap, plans, and closing records. A program continues from them on a
new T3 server. T3's journal replays the steps of one run. Its store connects steps, runs, and workflows.

### Keys in the store of T3

List keys with `t3 workflow store list <prefix>`. `<run>` stands for a full run id and `<id>` for its first eight
characters. A program keeps the `<id>` of its first run. `<issue>` stands for the encoded address of an issue. The
workflows never delete a value marked *stays*.

| Key | Module | Value | Kept |
| --- | --- | --- | --- |
| `children/<workflow>/<key>` | `runs` | The reservation of a child and its run id. `<key>` includes the random word | Until the parent has seen its end |
| `started-by/<workflow>/<key>` | `runs` | The run that started the one with this key. That means its parent or the run of the milestone before | Stays |
| `scratch/<run>/<name>` | `engine` | A private file, folder, or copy that a run made, with what identifies it. `<name>` stands for the whole path of one outside the folder of the run | Until the clean-up has removed it |
| `worktrees<path>` | `runs` | The chain of runs that hold a checkout | Until the last holder ends. A cancelled holder stays until the next one has checked its cleanup |
| `cancellation/<run>` | `runs` | `draining`, then `idle` | Stays |
| `run-settings/<run>` | `settings` | The settings of a run, with the roles of its input: for the runs it starts, and for the key that signs what it writes on GitHub. Also when it began and the issue in its input | Until that run ends, after its children and its last comment |
| `run-results/<run>` | `runs` | The result of a loop or an epic | Stays |
| `checkouts/<branch><path>` | `runs` | The last word on the work of a branch in a checkout. A run gives the state that it knew last there, and who has had the checkout since then. `others` has the words about other repositories with a checkout at that path | Until a recovery or a drop has put the work into a stash, or an epic removes the worktree. Stays for a checkout that a person lent |
| `review-loop/runs/<run>` | `loop` | The task, reports, answers, and position that `continue` takes over | Stays |
| `review-loop/hints/<hash>` | `hints` | The hints of one project | Until each hint expires |
| `review-loop/receipt/<run>` | `hints` | The last write of hints, to recognize a repeated one | Until the run ends |
| `review-loop/last-sweep` | `hints` | The time of the last search for expired hints | Stays |
| `epic/<id>/board` | `loop` | Requests between repositories and their answers | Stays |
| `epic/<run>/answers` | `epic` | The owner's answers during planning, each with the step that asked | Stays |
| `program/<id>/name`, `program/<id>/issue` | `program` | The title, the starting commit, and the issue of a program | Stays |
| `program/<id>/planning` | `planning` | The commits before planning started. Until a run accepts a plan, it publishes these, or what origin has beyond them | Until the build of the milestone ends |
| `program/<id>/answers/<milestone>` | `program` | The owner's answers about the plan of this milestone and about its work, each with the step that asked | Stays |
| `program/<id>/loops/<milestone>` | `program` | The run that made the branch for a loop's milestone | Stays |
| `program/<id>/closing` | `program` | An accepted milestone that GitHub doesn't show as closed yet | Until its issue closes |
| `program/<id>/owed/<milestone>` | `program` | Stand checks that a merged milestone still owes, without a sealed copy | Stays |
| `program-stops/<run>` | `program` | The latest stop of a chain, named by its first run | Stays |
| `scripts/<run>/<script>` | `runs` | The logs of CI or of a check, one for each attempt. Also the checkout as the last attempt found it or left it, how that ended, and whether its result counts for the commit | Until the clean-up of the run |
| `closed/<run>` | `engine` | Whether the run has seen its issue closed, for a later look without an answer | Until the clean-up of the run |
| `looks/<run>/<session>/<part>` | `engine` | What the brief of this session had of the hints and of the words of people | Until the clean-up of the run |
| `stashes/<run>` | `commands` | The worktrees whose work a command has put into a stash, for its answer | Until the clean-up of the run |
| `left/<run>/<session>` | `runs` | The checkout as the run saw it after this session | Until the clean-up of the run |
| `setup/<run>/began` | `runs` | The commits and the map that the setup of a program began with | Until the clean-up of the run |
| `accepted/<run>/<state>` | `runs` | With `true`, a person says that this state of a checkout belongs to the run | Until the clean-up of the run |
| `accepted/after-<run>/<state>` | `runs` | The same for a checkout that an ended loop left, when another run goes on there | Stays |
| `background/<run>/<session>` | `runs` | A look found the thread at work after the session had given its result | Until the clean-up of the run |
| `stands/<run>/<stand>` | `program` | The commands and variables that stop a stand. The end of a run stops each one left, whatever its outcome | Until `stack-down` exits with 0 |
| `ci-proof/<branch><path>` | `ci` | The commit and command of the last green CI on a program's branch | Until the next CI there |
| `pulls/<run>` | `github` | Pull requests that a run marks as ready | Until the run ends |
| `inputs/<workflow>/<id>/<run> <issue>` | `github` | The input a person started a run with, also of a run that ended before its first session. An epic adds the handoff that a person wrote | Stays |
| `comment-reads/<comment>` | `github` | The digest of the text of a comment that the architect has read | Until a session gets another text of the comment |
| `records/<issue>` | `github` | What runs said on the issue, in the order of the first requests: the digest of the marker, and its place in the order. Each request stands there with the digest of its text, the newest comment before it, its account, and the address of its comment. `seen` tells whether a look found that address by the text or left a doubt. The marker of an issue that a run made also stands here | Stays |
| `issue-beginnings/<site and marker>` | `github` | The random word for the text of an issue, the digest of that text, and the number of the newest issue, from before its creation | Until the store has the issue |
| `closes/<digest of issue and marker>` | `github` | The address of the comment that goes with the closing of an issue, and the number of reopenings before it | Stays. The advice to open the issue again replaces it |
| `edits/<address>` | `github` | The edits of a run that changes a part of a text of people: the digest of each with its account, and the number of texts before it | Until the text has what the run needs |
| `texts/<address>` | `github` | The digest of the title and the text that a run gave an issue, or the pull request of a branch, with its address. A request without a reply adds what it changes, and the number of texts and renames from before it | Stays |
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
| Pool `program-issue`, 1 | The search for the issue of a program and its creation |

A run gives its slot back before it asks the owner or waits for a child. `engine/slots.mjs` sets the limits for sessions
and CI.

### Files on the server

Each run has a folder `workflow-files/<run>/` in T3's data directory. CI logs, stand logs, and evidence stay for the owner and
for a continuation. [Follow a run](../../docs/follow.md) lists these places for the person who runs the workflows.

#### Private files of a run

`scratch/` holds long briefs, revision files, and copies of a commit. The copies for the look before a stash lie in the private Git directory of
the checkout. `engine/scratch.mjs` records each of them in the store before it makes one. The clean-up in `runs/runs.mjs` follows these records and never the content of the folder.
Whatever others put there stays, also in the place of something the run made. For this purpose, the record has the identity
of the file or folder: its inode number and the time of its creation. For a file, the record also gets the digest of the text.
The clean-up removes a file with this same text. An edit by a person stays, and so does
a file whose creation the server cut short. The clean-up also leaves a file whose record it can't read, such
as one of an earlier version. The server's log lists what the clean-up left.

The sessions of a run read these files, and so do the runs it started. The files stay until all these sessions and
their helpers have stopped.

| The run | Who removes its files |
| --- | --- |
| Ended by itself | Its own end. Each of its sessions has stopped by then |
| Ended by a cancellation | Its own end, after the runs it started and after a check of each thread |
| Ended without a clean-up: it gave up after four attempts, or T3 retired the run | The next run that claims its checkout, or any later run at its own end. The settings that a run keeps until its end show which runs still need this |
