# `program`: a goal built milestone by milestone

How a program plans, builds and merges its milestones, in a root of several repositories or in one that is the only
repository. What it shares with the other workflows (the idea, following a run, questions, where things are, the
limits, changing it) is in [the README above](../README.md); the epics it runs, `epic.json` and the rules of the
system are in [epic/README.md](../epic/README.md). The code is `program.mjs` and its modules `lib/program-*.mjs`, the
prompts are in this folder.

```mermaid
flowchart TD
  goal([the goal: a text or a file of the root]) --> ms["Architect: bring the roadmap up to date,<br/>detail only the next milestone"]
  ms -->|claims completion| verify["Check citations and review the goal independently"]
  verify -->|gaps| ms
  verify -->|verified| fin([done])
  ms --> epic["the build of the milestone, from the branch program/id:<br/>an epic, or a review loop where the root is the only repository"]
  epic -->|"passed, with qa or e2e"| build["With qa or tests to run: ask for the stand's builds;<br/>with tests to write: a loop of the root writes them"]
  build -->|"qa, or tests to run"| stand["The stand comes up: the requested end-to-end tests run on it,<br/>QA uses what was built, as its user would"]
  build -->|"tests only to write"| merge
  epic -->|"neither, or not passed"| merge
  epic -->|no result| halt
  build -->|"exit 75"| need{{"Owner supplies the missing prerequisite"}}
  stand -->|"exit 75"| need
  need -->|"again, same commits"| build
  need -->|stop| halt
  stand -->|"it does not start: a loop of the root repairs the cause, test first"| stand
  stand -->|"a test fails: repair on the current branch"| stand
  stand -->|"falls short, twice at most, and the epic left no rest"| again["built again, from the branch of the build before:<br/>a new epic, or the same loop continued"]
  again --> build
  stand --> merge{"passed, and not one the owner asked to see;<br/>or the first in a row to fall on its stand alone?"}
  merge -->|yes| ff["Merge: program/id moves forward to the milestone"]
  merge -->|no| askMerge{{"Owner, on the same stand: merge, drop, stop;<br/>merge only clean work at the listed commits;<br/>again, when its build passed and its stand did not"}}
  askMerge -->|"again, the cause repaired"| build
  askMerge -->|merge| ff
  askMerge -->|drop| next
  askMerge -->|stop| halt([stopped])
  ff --> next["Start the run of the next milestone, with the report of this one"]
  next --> ms
```

## Planning a milestone

- **Nothing is planned whole in advance.** The architect reads the goal, the roadmap and how the milestone before
  ended, and details only the next milestone: a part that works end to end, sized to one build: at most about 12,000
  changed lines per repository, tests included, and not far below it. The one after a milestone that did not pass
  closes what it left open. One run is one milestone: it starts the next run and ends, so each journal stays short.
- **Recurring problems.** The first planning brief shows [independently confirmed observations](../review-loop/README.md#temporary-hints)
  from the program's worktrees. The architect can consider a lasting fix. The observations stay private
  and give no authority to expand the goal.
- **A new product starts with the skeleton**: every repository running together through `stack-up`, on the thinnest
  path through the system.
- **The current plan** lives in `engineering/roadmap.md` by default. The architect commits outstanding work,
  open questions, live constraints and owner directions with their end conditions. It links to the goal and
  `engineering/decisions.md`. Completed work leaves the plan. Git and issues keep the history.
- **A PRD is planning input.** Keep it through every milestone, interruption and retry. Each task says how the
  reader's scenario changes. Missing evidence goes back into the plan. The architect keeps unresolved questions
  in `engineering/assumptions.md` and clears the program's work from the roadmap at completion.
- **Compatibility follows project policy.** The architect and reviewers check owner decisions, supported
  versions, actual consumers, data and interfaces. A goal silent about releases leaves these protections in
  place. The architect lists proposed new obligations in `decisions` for the owner.

## Finishing a goal

For every goal, including plain text, the architect returns a final note and `coverage` linking each criterion
to a test or manual page. Behaviour needs tests. When the architect claims completion, a separate session on the architect’s model
[reviews the goal](completion.md) against the code, the evidence, owner decisions and unresolved stand results.
It returns concrete gaps to the architect. If the review cannot run, the program stops with its reason.

The workflow checks that the note and list have content and each entry names a criterion and a nonblank line
in a file on the owning repository's `program/<id>` branch. It adds the addresses to the note. Keep the mapping
out of the repository.

When the goal names the root `PRD.md`, the file must be present on the program branch to plan another build.
The architect retires it only after checking coverage and removing pointers. The workflow checks its absence,
verifies `prdSource` against the parent of the deletion on the program branch and reads the file at that commit.
It checks local Markdown links in the root repository, plus references by name in the roadmap, `AGENTS.md` and
`CLAUDE.md`. A run interrupted after deletion checks the same source again. If work remains, the architect
restores the input before continuing. Other goals leave the PRD alone.

Before completion review, the program checks the map and root, then checks changed members in parallel.
Each needs a clean program branch and green CI at the cited commit. Reuse requires the same worktree,
branch, SHA, gate commands and shared root SHA. Otherwise only `ci` runs, under the project's budget.
Failures block completion and go back to the architect within the planning limit. After the last attempt
PRs stay in draft. GitHub gets the failing step names and a link. Private diagnostics stay in T3.

## Building a milestone

Who builds it depends on the root (`lib/program-build.mjs`). The milestones, the roadmap, the stand and the merge are
the same for one repository and for several; what several repositories add (scouts, a plan across them, seams,
requests) is all in `epic`. So a root whose `epic.json` names other repositories gets an `epic` per milestone, and a
root that is the only repository (no `epic.json`, or one that names only `root`) gets one `review-loop` per milestone,
with no epic between:

- The loop's coder and reviewer get the architect's task as it is, so that task carries the numbered criteria
  an epic's architect would write ([by-loop.md](by-loop.md); [by-epic.md](by-epic.md) for a root of several). No
  scout and no second plan run, and the loop's own summary is the milestone's.
- The task is reviewed before it is built, as an epic's plan is and by the same code ([Plan
  review](../epic/README.md#an-epic-phase-by-phase)), here against the goal, the roadmap and the code
  ([plan-review.md](plan-review.md)). What does not block goes with the task to its loop and onto the milestone's
  issue. Each enabled round needs a valid review. If all reviewers fail, the first goes through session
  recovery before the build can start. The architect's `note` names missing reviewers. A draft with a question to the owner is
  answered first. An objection stays open through clarifications and draft corrections until the architect
  explicitly withdraws it, a new review replaces it or the owner resolves it. A milestone its stand sends back is not planned again, so not reviewed again. In a root of several
  repositories the milestone's task has no review of its own: the epic's plan of it has.
- The program makes the milestone's branch itself, `milestone/<id>-m<n>` (`-<attempt>` when it is planned
  again), in the program's worktree; the loop is reviewed from `program/<id>`, so its reviewer sees the whole
  milestone.
- The optional `epic.json` can name the `roadmap`. The loop uses the root's `t3.json`. Of
  `epic` of the program's input the loop takes `ciCycles` and `reviews`, `planReviewers` are the reviewers of
  the milestone's task (`[]`: no review), and `approvePlan` puts the reviewed task before the owner, who
  approves it, requests a revision or stops. On the last planning turn only approval and stop are available.
  An unresolved question then ends planning without collecting an answer.
- A loop that did not pass within its limits goes to the owner like any milestone whose build did not pass, and gets no
  more rounds from that question: a stop and `"program": "<id>"` plan it again and go on with its work.
- The rules of the system (`engineering/system/`) reach the loop's sessions by the repository's own pointer, not in
  their prompt: only an epic puts them there.

In both:

- **The program's branches.** Every repository has `program/<id>`, and each milestone's build starts from it.
  The program checks all gates and shared rules at the selected commits, using current program heads
  for existing branches. It checks the resulting worktrees against those commits after setup.
  Before creating a branch the program saves its starting commit on the program issue or, for a local
  program, in `program/<id>/bases`. Later runs use those commits for delivery and PRD retirement.
  Switching the main checkout or moving a named base leaves those ranges intact. Recovery stops if an
  existing branch lacks its starting record or no longer descends from that commit. A
  merged milestone moves those branches forward to the commit its build ended on. `main` is never touched: the owner
  merges the program's branches when they choose.
- **One folder per repository.** Every repository has one worktree of the program, and each milestone is built in it,
  on its own branch (an epic's `epic/<id>`, by `worktrees` of its input; a loop's `milestone/<id>-m<n>`): the
  milestones follow one another, so one folder holds their builds, and a milestone starts on the build cache of the
  one before. After a merge or a drop the folder is back on `program/<id>`. Dropping a milestone saves
  uncommitted work in a stash named after its branch, including untracked files regardless of Git's display settings.
  Ignored files stay in place. A conflicting checkout or unexpected branch stops the switch.
- **A milestone built in part.** The epic's architect may plan the first part of a milestone that works end to end,
  and names what it left out (`rest` of its plan). The milestone is merged and closed like any other, with what was
  left out in its closing comment, in its report and before the architect of the next milestone, whose issue names the
  milestone it follows; that one gets a comment with the address of the next. Its stand still judges the whole task of
  the milestone: when it fails, the milestone did not fit one epic, so no epic builds it again, and its report says so
  and names what the epic left out: the workflow's plan of the milestone, not its code, needs a look.

## What is looked at on the stand

- **A stand only when the milestone needs one, and its builds asked for ahead.** The stand comes up when the
  milestone's build passed and its plan has `qa` or requests an end-to-end run (`e2e.run.mode` is `all` or `named`). Tests
  that are only to be written need none, and the milestone is done without one. As soon as the build of a milestone
  that needs one has passed, the run asks for the stand's builds by the root's `stack-build`: the images build while
  the end-to-end tests are written. No other push of the program's work builds an image. The stand of [a milestone the
  owner is to look at](#the-owner-and-the-program) is another matter: it is the one these checks left or, where they
  left none, one brought up for the owner.
- **End-to-end tests are the root's, on the owner's request.** An end-to-end test runs the whole system as it is
  deployed, so no build of a milestone writes or runs one. When the owner asked for such tests (in the goal, on the
  program's issue), the architect gives the scenarios to write in `e2e.write` (empty for existing tests).
  After the build passes, a review loop in the root's worktree writes new tests on the milestone's branch.
  For `"run":{"mode":"none"}` the tests stay unrun. For `"run":{"mode":"all"}` the root's `stack-e2e` runs
  without arguments on the stand, so the suite includes tests added or renamed after planning.
  For `"run":{"mode":"named","names":["export"]}` it receives each name as a separate argument.
  Only `named` takes names and it requires at least one nonblank name.
  A failure goes back to the writing loop while its branch is current. On a rebuilt epic's new branch
  a fresh loop gets the original task, test scenarios, reports, failure output and log paths. After a test
  repair the tests run again. A product fault sends the milestone back for another build as after QA.
  The milestone issue links the result in T3. A loop that does not pass fails the milestone, and what it
  changed runs on no stand before another loop that passed has had it reviewed. A project of one repository is the
  same case: its root is the whole product.
- **Shared checks after writing or repairs.** Before merge the program checks each reviewed member
  whose epic used a different root commit. It runs that member's `ci` once against the final root,
  including when tests were only written. A failure or a change to binding rules since the member's
  review counts as a failed build and needs your decision.
- **QA uses what was built as its user would, and the milestone is built again until it holds.** When the architect
  listed user actions in the milestone plan’s `qa`, its build
  passed and the requested end-to-end tests ran green, QA looks at the same stand. Each QA session goes once through
  each door the milestone's task opens, the one a user goes through: a page in the browser, a command of the product's
  CLI, a call of its API or MCP server, a script the stand named. Its doors are what `stack-up` printed, which it
  reads from the stand's file. For a scenario with changed instructions it follows those steps in the same check,
  reading the page from the milestone's worktrees. No extra stand or regression tour runs for documentation.
  QA uses no other login, goes behind the product nowhere (no console of a cloud, no tool
  of a provider), walks no earlier work unless the task names it to be checked again, provokes no fault and waits for
  no timer: the loops' acceptance tests stay the gate. It says `pass`, `fail` or `blocked` of each check, without
  looking for why. Each planned id needs exactly one result, including a separate `blocked` for each action
  that lacks an address or login. Each performed check needs a readable nonempty evidence file even for a
  local program. QA masks credentials and measures the file before submission.
  For GitHub, QA keeps each submitted capture within 500 KiB, retaining larger originals separately.
  The workflow records SHA-256 hashes and commits disposable copies under the normal Git hooks.
  Before push the entire commit must contain exactly the declared regular files with their original
  blob hashes and no parents. The milestone issue links that commit. Delivery removes the Git copy.
  If a file is missing, its size differs or the commit fails verification, QA retries once in a fresh session
  on the same stand and commits. The earlier files and diagnostics stay available. A second capture failure,
  a skipped action that QA performed earlier or a failure that disappears on recapture stops the stand
  and blocks automatic merge. A failed push stops the stand and retries delivery of the saved commit.
- **Built again.** When a check fails (or the stand does not start, after the loop that repairs its start), and the
  epic left no `rest`, the milestone is built again from the branch it ended on: by a new epic, the issues of the one
  before closed and its architect told the task, what was built and what the stand showed; or by the same loop
  continued, on the same branch and with its history, told what the stand showed. Then its stand is checked again,
  end-to-end tests first. After two such builds a milestone its stand still fails did not pass.
- **When the stand gives no verdict**, the program reports "⛔ Not checked" and skips rebuilding the milestone.
  This happens when a required `stack-up` or `stack-e2e` script is missing or times out, or when the loop repairing
  startup finds no cause in the code. The root still writes any requested tests. QA can also return no result,
  make no check or report `blocked` for a problem outside the system, such as a browser that could not start.

The workflow verifies clean worktrees on the expected branch and commits inside the stand steps and
before and after QA. A successful repair loop supplies the new root commit. An owner repair is recorded
on `again`, except after exit 75 when the original commits remain required.

Every result of the stand is a line of the milestone's report on the program's issue ("On its stand"). The stand the
checks left goes down once the owner answered, or at once when they are not asked.

## The owner and the program

- **Exit 75 needs the owner immediately.** After a successful build, `stack-build`, `stack-up` or `stack-e2e` can
  report a missing prerequisite. The program waits before merging or spending another milestone, even with
  automatic merges. Follow the script's instructions on the host and choose `again` to retry with the listed
  commits. The program stops any old stand first. A changed worktree pauses the retry. A repeat asks again.
  Choose `stop` or withdraw the question to leave the work on the milestone branch. This also applies to a
  stand brought up just for the owner.
- **When the owner decides on a merge.** A milestone that passed is merged without asking, and the program goes on to its
  goal. The owner decides on a milestone whose build did not pass, on the second in a row that fell on its stand
  alone, and, when they asked to see the milestones (`autoMerge: false`), on each that passed and gives them something
  to see or try (the architect's `review`; a milestone only the agents need, such as groundwork or a refactor, is
  merged unasked). They decide on the work itself, not its code: the stand stays up until they answer (the one the
  checks left, else one brought up for them), with what it showed and the worktrees. Merge it as it is (the next
  milestone closes what it left open), drop it, or stop. A build that left no commit has nothing to merge, so only drop
  and stop are offered. A build without a result ends the program. A dirty checkout or a changed commit
  limits the choice to `drop` or `stop`, even after a stand has started. Stop to keep the worktree as it stands.
  The merge checks all worktrees again after teardown and pauses on a mismatch. A retry keeps any
  branches already advanced to the accepted commits.
- **Other stand failures are the next milestone's to repair.** Its build passed, and its stand failed or
  could not be checked: it is merged unasked, so that the next milestone has the code to repair, and reported for what
  it is ("❌ Not done", "⛔ Not checked") with what the stand showed and what stood in the way, on its issue, on the
  program's and in T3. The next architect gets the same in its report, and plans that repair before any new
  scope, with the work of the milestone before checked again: other agents than those who did not manage try. When the
  milestone after it falls so too, the fault is proven and the owner decides. A run that goes on with the program
  counts it and tells its architect as well.
- **The owner repairs the cause and has it checked again.** Asked about the second in a row, they may be who can
  repair it: what failed a milestone on its stand, or kept it from being checked, may be a tool this machine lacks, or
  a few lines they commit on the milestone's branch, in its worktree. Besides merge, drop and stop they answer
  `again`, and take the time they need: the stand goes down, comes up and the work is checked once more, their commits
  included, from its builds on. When commits changed after review, the owner sees both commit IDs and decides
  whether to merge even if the stand passes. The rebuild limit applies across all rounds. A milestone whose
  loops did not pass has no `again`: its stand was not reached.
- **The owner speaks on the program's issue.** The architect of a milestone gets the comments there that no run wrote
  and none has read, of those who may write to the repository (its owner, a member, a collaborator), except the
  [commands](../README.md#commands-on-an-issue) that begin with `/t3`: the oldest 20 unread, a long one cut with the
  command that prints it whole. It takes each for what it is. A decision says what holds when the program is over (a
  choice of the product settled, a rule set, an access or a budget given): the architect records it where the root keeps the owner's decisions. A direction says what this program is to do ("this first",
  "QA once more", "milestones of up to 13,000 lines", "ten hours without questions", "stop"): the architect carries it
  out and records it as no decision; one that holds beyond the milestone stays in the roadmap until it ends, and one
  to stop ends the program (`stop` of the architect's result). An "ok" to the agents' choices is an acceptance, which
  makes none of them the owner's decision. An observation, a hint or a wish it acts on (a fault repaired, a wish
  planned). Its `note` answers them, says what it took each for, and asks what a later milestone needs. Once its plan
  stands, the program rechecks comment IDs and `lastEditedAt` in batches before marking them with 👀.
  It checks each reaction and the returned revision separately, including when only part of a batch succeeds.
  The reaction survives an edit. T3 records the acknowledged edit time and shows a newer edit to the
  architect again. A fresh T3 reads edited comments again. A failed reaction also leaves a comment unread.
  Before completion review, after it and on delivery, the program checks every page for unread revisions absent
  from the planning thread. The next batch goes to the same architect and invalidates the completion claim.
  Reviewers see the same comment excerpts and owner answers across batches. A [large brief](../README.md#limits)
  reaches the session as a file, including the commands to read long comments. A failed read pauses completion.
  If an instruction arrives during delivery, the program returns PRs it marked ready at the same SHA to
  draft and changes the closing reference to a link. It verifies each PR before replanning. If a PR was
  already ready or GitHub lost the transition reply, check its head and return it to draft before resuming.
  A comment left for a later milestone gets no reaction yet.
- **The architect asks only what blocks the next milestone.** A decision a later milestone needs waits in the
  roadmap, and the run that plans that milestone asks it. A question gives the owner what to decide on: the
  options, what each changes, a recommendation.

## The stand

Scripts of the root's `t3.json` bring the system of a milestone up and down (`stack-up`, `stack-down`), ask for its
builds ahead (`stack-build`, optional) and run the end-to-end tests on it (`stack-e2e`, for a milestone that has some):

```json
{
  "scripts": [
    { "name": "ci", "command": "mise run ci" },
    { "name": "stack-up", "command": "./scripts/stack-up.sh" },
    { "name": "stack-down", "command": "./scripts/stack-down.sh" },
    { "name": "stack-build", "command": "./scripts/stack-build.sh" },
    { "name": "stack-e2e", "command": "mise run test:e2e --" }
  ]
}
```

The program reads them in its worktree of the root, on the milestone's branch, once the build has ended: the build may
write the first three, and the loop of the root that writes the end-to-end tests writes `stack-e2e`.

`stack-up` starts the system from the milestone's worktrees and **returns** (it leaves the services running in the
background). What it prints on stdout is what QA and the owner get: the addresses to open, the logins, what to know,
and each handle QA may use (a CLI, a script). It leaves the addresses and the logins for `stack-e2e` too, in a place
named after `EPIC_ID` that script reads (a file, the running project). Its log goes to stderr, and holds no login. It
runs in the root's worktree with a bare environment: `PATH`, `HOME`, the user, `SHELL`, the locale, `TZ`, `TMPDIR`,
`DOCKER_HOST`, `XDG_RUNTIME_DIR`, and:

| Variable | Value |
|---|---|
| `EPIC_ID` | the name of the milestone's build: the id of its epic, or `<id>-m<n>` of a loop's branch. Everything the stack creates carries it (a compose project, a port range, the data), so the stacks of two epics run at once and `stack-down` removes this one whole |
| `EPIC_ROOT` | the program's worktree of the root, on the milestone's branch |
| `EPIC_REPO_<NAME>` | each supplied worktree, including `EPIC_REPO_ROOT` without a map (`web-app` becomes `EPIC_REPO_WEB_APP`) |
| `EPIC_STATE` | Private directory for resource IDs, addresses and logins shared by start, E2E and stop. Keep these out of evidence. |
| `EPIC_EVIDENCE` | the stand's evidence folder. A new QA capture uses a sibling folder with the suffix `-recapture-<random>` |

Stack scripts load their own secrets. Services inherit only the variables listed above.

The program keeps all a stack script printed in `~/.t3/workflow-files/<run>/stand-<EPIC_ID>/<stand>/`, a folder per stand of the
milestone (`<n>-<k>` of its checks, `<n>` of one brought up for the owner), apart from the evidence: `<script>.out`
(stdout) and `<script>.log` (stderr), files only the server's user reads. GitHub gets the verdict and a link to T3.
The owner's T3 question includes private diagnostics and any instructions for exit 75. For a running
stand it gives the command to read `stack-up.out` on the server. QA reads the same file for addresses
and logins. T3 keeps its contents out of the journal, including live output. A script result uses only
the last 3000 characters of the visible output for both the excerpt and the last line.
If a log cannot move into place, the result gives its private capture path. A storage error leaves
the script's exit code unchanged so that cleanup can still finish.

A lost startup reply can repeat `stack-up` with the same `EPIC_ID` and `EPIC_STATE`. Find and reuse
resources created during a partial or complete start. One stop must remove them all and leave other stands up.
An E2E repair keeps the failed run's output and log. Its retry uses `stack-e2e-<n>-<k>-again` for both files.

`stack-down` runs from a temporary checkout of the commit saved at startup. Its working directory,
`EPIC_ROOT` and the root's repository variable point there. Keep the stop script and its dependencies
in that commit. Use `EPIC_ID` and the resource identifiers saved in `EPIC_STATE` during startup,
including after a partial start. A repeated stop must also succeed when the resources are gone.

`stack-build` and `stack-e2e` run in the root's worktree with the environment of `stack-up`. `stack-build`
gets the server's GitHub token besides (`GITHUB_TOKEN`, `GH_TOKEN`), since its push asks for the builds and nothing it
starts outlives it.

- `stack-build` requests missing images by SHA and returns immediately. Skip requests already pending
  or built. The program orders ahead while tests are written and repeats the order when the writer
  or a startup repair moves the root. It also orders before an owner preview. Only this script can push.
  `stack-up` waits for those images. A build request failure other than exit 75 is reported and startup proceeds.
- `stack-e2e` runs the end-to-end tests against the stand that is up under `EPIC_ID`: the tests its arguments
  name, all of them with none. It starts and stops no stand, and exits non-zero when a test fails; the end of what
  it prints goes to whoever repairs the failure.
- Reserve exit 75 in `stack-build`, `stack-up` and `stack-e2e` for access, a budget or a host tool the project
  cannot supply. End stderr with what is missing, the link or command to get it and how to enable it. Keep
  secrets out of this message. It goes straight to [the owner](#the-owner-and-the-program).
- A `stack-up` that exits with another failure goes to a new review loop in the root's worktree ([stand-red.md](stand-red.md)).
  The loop gets the end of its log, the paths of its files and the line that
  runs it as the stand does, with the stand's environment alone. It finds the cause, writes first a test in the gate
  that runs the stack script as the stand does (its real entry and shell options) and fails on the commit the start
  failed on, then the fix that turns it green; a test harness that runs the scripts unlike the stand is repaired with
  it. A longer wait, a retry, a step skipped, `|| true` or a looser check is no repair, and the task the reviewer
  reads says so. A cause no code gives it leaves unchanged and reports: the milestone then counts as not checked. When
  the loop passed and moved the root, `stack-up` runs once more. A start
  that still fails counts as above. The loop is no build of the milestone again.
- Before a stand check, each worktree must be clean and on the milestone branch at the expected commit.
  A mismatch pauses the step. Only `again` for an ordinary stand failure can include new commits.
- A loop that writes or repairs tests or repairs the stand must pass at the clean worktree HEAD it reports. If it stops or
  its reported head differs, its work stays on the milestone branch for the owner to decide; it is not treated as a
  stand failure to merge automatically. Cleanup precedes a startup repair and any question about exit 75.
  A failed stop prevents repair or restart. An interactive acceptance question keeps a working stand up.
- `stack-down` must be idempotent and exit 0 only once the stand is gone. A failure goes on the milestone's
  issue. The run retries the saved stop command once. A further failure pauses the run before any merge,
  drop, rebuild or handoff. Fix the cause and resume the failed step. Cancellation also retries the stop.
  The worktrees remain reserved while a stand record remains. A replacement program retries cleanup first.

Define `stack-up` and `stack-down` together. The project check rejects a partial pair before startup.
Both may be absent while a milestone or the loop writing the tests creates the stand. The program reads
the scripts again from the resulting worktree. A root that still has no pair leaves no stand: the owner is shown none, and a milestone with QA or end-to-end
tests to run is not checked. At its [time limit](../README.md#limits), a script is stopped with its process group,
including a background server that `stack-up` started in that group. A `stack-up` or `stack-e2e` cut short leaves
the milestone not checked. A timed-out `stack-build` is reported and startup goes ahead. A timed-out `stack-down`
leaves the stand recorded for another stop.

## GitHub

See [GitHub](../README.md#github) for shared behaviour. A program uses one history location for its id.
With a GitHub origin and no explicit `issue`, it finds or opens its issue by marker. A GitHub failure pauses
the step. Resuming looks for the same marker even if the response to creation was lost. A supplied or
discovered issue remains the program's issue across milestones and restarts. Without either a GitHub
origin or an explicit issue the program keeps its history in T3, even if an origin is added later.

- **The program's issue** is the owner's page. One the program opened itself is named after the goal (the first
  heading of the file the goal names) and typed "Epic"; the program's id is in its body, as the name of the branch
  and in the marker, and nowhere in a title. It enters "In review" when the goal passes independent review
  and the full set of required pull requests is ready. A repository with no new commits needs none.
- **A milestone** is an issue of the root repository under the program's issue, typed "Feature", "In progress"
  while it is built and "In review" while the owner decides on it. Its epic runs with that issue and
  `push: false`, so the repositories' issues hang under the milestone, and no pull request goes into the default
  branch for a milestone alone: its work lands in `program/<id>`. A review loop that builds a milestone gets that
  issue for its questions, makes no issue of its own, and its summary is in the milestone's report.
- **A milestone's comments** on the program's issue are a few lines in groups led by one sign: when it is planned, the
  architect's `note` (💬) and what it left to the owner (🙋), with the addresses of the milestone's issue and of the
  roadmap, or no comment when there is neither; when it ends, the milestone in a word (✅ done, ❌ not done, ⛔ not
  checked) and what was done, what the owner owes (🙋), what was left for a later milestone (🧩) and the pull requests
  (🔀). An epic's plan and whole summary and what the stand showed are on the milestone's issue; a review loop leaves no
  short head, so the report shows its summary whole. Folded under the report are [TIL](../review-loop/README.md#reading-the-counts)
  for the milestone's review loops, Tokens for what its sessions spent and Context for the size of each session's
  context. The TIL heading shows reuse across runs and how often hints appeared. Expand it for the counts by role. The text of
  hints stays out of the table. Tokens counts each provider turn once, including child threads. For Claude
  children without turn counts it reads local transcripts. Claude's ledger can also cover compaction and
  background work. Only the excess over recorded native child usage appears below the table, with cache
  included in input. The report includes automatic retries. **Tokens · partial** means a turn, session or
  attempt lacks full counts. Missing Context events alone leave a dash and do not affect token totals.
  Context identifies subagents by step and number. Run `node ~/.t3/workflows/lib/usage.mjs <runId>` for
  the tables of any run. Add `--titles` only for local diagnosis. The titles may contain private details.
- **A merged milestone** needs room in its closing comment for all accepted commits and the exact remaining
  task. The epic asks its architect to shorten an oversized plan. The program checks the record again
  before merge. Only the accompanying explanation may be shortened, with a visible notice.
  The program first fast-forwards the local branches, then publishes each accepted commit to
  `program/<id>` on that repository's `origin`. A failed push pauses the run with the milestone open.
  Fix the failure and use `/t3 resume`. A retry skips commits already reachable, including those under newer
  commits. The closing step verifies each SHA locally and on origin before recording the list and closing
  the milestone. It then closes the repositories' issues and updates the draft pull requests into the
  default branches. A dropped milestone closes its issues as not planned without publishing its build. A
  pull request lists the program's milestones and says "Closes" for each issue of its repository that a merged
  milestone closed (the milestone's issue in the root, a repository's issue in its own), so GitHub links them; the
  issues are closed already, the word only links them.
- **A question to the owner** is laid out [as every one is](../README.md#questions-to-the-owner); the architect's has the
  program's pull requests too. That of a milestone to merge says why it is asked (it did not pass, with its outcome, its
  stand could not be checked, or the owner asked to see it), and has what its stand showed, the milestone's issue and
  its diff over `program/<id>`. The comparison fixes both commits by SHA. The milestone push
  publishes both, even before the first program push. The root goes first, even for an unchanged local
  base. Before pushing a member the preview checks the exact root SHA on origin. Hosted CI needs that
  SHA as a required input or a pin in the member change. Without a difference in any repository
  there is no merge choice or extra preview.
- **The run that ends the program** reuses the draft list for the accepted commits when a merge reaches
  the milestone limit or an owner stop. A stop before merge can still publish the plan.
  At goal completion the program records each branch tip before checking citations and gives those commits to the
  reviewer. It checks them again before publication and at the ready step. A changed branch pauses delivery.
  Restore the reviewed tip or cancel and replan. A failed publication resumes at the missing delivery.
  A stop or milestone limit leaves drafts. A comment on the program's issue lists the pull requests.
- **What closes the program's issue.** The owner, or their merge of the program's pull request when the
  architect held the goal reached, the program has one pull request, and it opened the issue itself.
  Only then does the pull request say "Closes"; before that, and with several repositories, it says "Part of", so
  no merge midway and no merge of one repository of several ends the program on GitHub.

## Going on with a program

`/t3 stop` on the program's issue ends it after the milestone under way ([Commands on an
issue](../README.md#commands-on-an-issue)). To stop it midway, cancel the run of `program` (`/t3 stop!` there, or
`t3 workflow cancel <run> --reason "<why>"`): it ends its build, the loops and the stand, says on the program's issue
and in T3 what happened and how to go on, and what was built stays. Direct cancellation also stops
the chain before cleanup. It cancels active successors even if the reply to `next` was lost.
An explicit restart has its own chain.

`/t3 resume` on the program's issue goes on with its [saved settings](../README.md#settings-on-resume).
To start by hand, give `"program": "<id>"`, the same `root`, `goal` and `issue` and all settings you want to keep. Either takes a program that reached its limit of milestones, stopped, was
cancelled or lost a run to a restart of T3. The id is in the program's issue: the name of its branch, `program/<id>`,
and the marker `<!-- t3 program <id> -->` of its body and of each run's comment.

- **GitHub says where the program stands** (`lib/program-told.mjs`). Recovery checks the sequence of
  milestone sub-issues and the workflow's closing comments. A manual close as not planned counts as a drop.
  A completed milestone needs the workflow account's unedited closing record and the full list of accepted
  commits. The unedited closing marker records merge or drop, the stand failure flag, the accepted
  revisions and the exact remaining task. Owner prose cannot change that record. A gap, missing proof or missing commit stops recovery. Check the named issue and branch.
  Restore the published history or reopen a manually completed milestone to plan it again.
- **A new clone** fetches the program branches from origin. A stale local branch advances only by fast-forward.
  A divergent checkout needs the owner to reconcile it. Every accepted SHA must be reachable from the
  corresponding local and remote branches, even after a later drop. Unpublished work and stashes stay on
  their machine. Only a program outside GitHub uses T3's store to track settlement.
- **Repository names stay in the program.** A milestone may add a repository. It cannot remove,
  rename or redirect an existing member. The workflow checks the root commit before advancing any
  branch. Setup and recovery require all names in the program's starting commit records.
- **Recovery prepares each worktree once.** The history step selects the program commits and reads the
  committed map. Before creating or advancing branches it checks all gates and shared rules. Setup
  checks the revisions again. If one changed, start a new recovery to read the current history. Setup
  returns each checkout to its program branch before listing unfinished work so the architect and
  the build see the same branches and stashes.
- **It goes on after the last milestone that was merged or dropped.** One that was neither is planned again, under its
  number and on its issue, whose title and body become the new plan's; a comment there says how the attempt before
  ended, and the issues that attempt made are closed as not planned. Either way its architect gets the report of the
  last one merged or dropped that the run which settled it wrote, the owner's reason in it. If a run ends
  between merging the work and closing the issue, the next run plans the open milestone again.
- **Its build goes on with the work begun:** the branches of all its attempts, the owner's commits on them too, the
  local and remote tips by SHA (including divergence without moving the local attempt),
  the stash of uncommitted work, each loop's latest report and saved owner replies, with links to the history in T3.
  The architect, build, E2E and stand repair loops receive this private handoff separately from the published task.
  The first session that writes code in a repository merges the commits into the branch it works on.
  The loop then reviews the whole. The architect starts anew only on the owner's word on the issue (`fresh`). What a
  stop costs is the plan made again and the session it cut off.
- **Before switching to a loop branch** the program reserves the attempt under
  `program/<id>/loops/m<n>[.<attempt>]` in T3. Recovery can shelve work even when cancellation
  prevented dispatch. A guessed branch name alone gives no permission to switch or stash.
- **A cancellation takes time.** The program waits for the [worktree handoff](../README.md#worktree-ownership)
  before stashing unfinished changes or switching branches. That includes cancelled loops for end-to-end tests
  and stand repairs, even after their parent's status changed to `cancelled`.
- **It refuses to start while a run of the program is under way.** A paused one is resumed instead. One that T3
  [retired](../README.md#changing-the-workflows), of the program or of its milestone's build, never goes on: the new
  run cancels it, with the run that waits for it and the loops it started, stops the stand it left up, and says on the program's
  issue what it ended and why. While the build of a retired run of the program
  still works, it refuses too: wait for that build to end, or cancel it (`t3 workflow cancel <run>`, the run the
  refusal names), then start again. The result of a build that ended so is not taken over: its milestone is planned
  again, with its work.

## The input

| Field | Default | What |
|---|---|---|
| `root` | | the absolute path of the root repository's checkout: the root of several repositories, or the one repository of the product |
| `goal` | | what to build: the text, or the file of the root that holds it. It is always given: the issue is where a program reports, not where it reads the goal |
| `issue` | one the program opens in the root repository | the address of the program's issue in the root repository: the program reports to it on [GitHub](#github) |
| `thread` | | the starting thread id for finding the runs and [saved milestone reports](../README.md#start-and-follow-a-run) |
| `autoMerge` | `true` | `false`: show the owner each milestone that passed and has something to see, on its stand, before it is merged |
| `milestones` | `10` | at most this many milestones from this run on |
| `base` | each checkout's `HEAD` | where the program's branches start |
| `architect` | Astra on `codex-coder`, high | the program's architect and independent completion review |
| `epic` | | fields of each milestone's epic. A loop takes `ciCycles` and `reviews`. The milestone plan takes `planReviewers` and `approvePlan`. |
| `qa` | Terra 6.1 on `codex-coder`, medium | the model of the session that uses on its stand, as a user would, what the milestone built |
| `program` | | the id of a program to [go on with](#going-on-with-a-program) |
