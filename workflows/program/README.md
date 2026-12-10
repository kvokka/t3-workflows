# `program`: a goal built milestone by milestone

How a program plans, builds and merges its milestones, in a root of several repositories or in one that is the
only repository; the epics it runs, GitHub, the limits and changing the workflows are in
[epic/README.md](../epic/README.md).

```mermaid
flowchart TD
  goal([the goal: a text or a file of the root]) --> ms["Architect: bring the roadmap up to date,<br/>detail only the next milestone"]
  ms -->|the goal is reached| fin([done])
  ms --> epic["the build of the milestone, from the branch program/id:<br/>an epic, or a review loop where the root is the only repository"]
  epic -->|"with qa or e2e"| build["Ask for the stand's builds;<br/>with e2e to write: a loop of the root writes the tests"]
  build --> stand["The stand comes up: the end-to-end tests named run on it,<br/>QA uses what was built, as its user would"]
  epic -->|neither| merge
  stand -->|"it does not start: a loop of the root repairs the cause, test first"| stand
  stand -->|"a test fails: back to the loop that wrote it"| stand
  stand -->|"falls short, twice at most, and the epic left no rest"| again["built again, from the branch of the build before:<br/>a new epic, or the same loop continued"]
  again --> build
  stand --> merge{"passed, and not one the owner asked to see;<br/>or the first in a row to fall on its stand alone?"}
  merge -->|yes| ff["Merge: program/id moves forward to the milestone"]
  merge -->|no| askMerge{{"Owner, on the same stand: merge, drop, stop;<br/>again, when its build passed and its stand did not"}}
  askMerge -->|"again, the cause repaired"| build
  askMerge -->|merge| ff
  askMerge -->|drop| next
  askMerge -->|stop| halt([stopped])
  ff --> next["Start the run of the next milestone, with the report of this one"]
  next --> ms
```

- **Nothing is planned whole in advance.** The architect reads the goal, the roadmap and how the milestone before
  ended, and details only the next milestone: a part that works end to end, sized to one build: at most about
  12,000 changed lines per repository, tests included, and not far below it. The one after a milestone that did not
  pass closes what it left open.
- **Who builds a milestone depends on the root** (`lib/program-build.mjs`). The milestones, the roadmap, the stand
  and the merge are the same for one repository and for several; what several repositories add (scouts, a plan
  across them, seams, requests) is all in `epic`. So a root whose `epic.json` names other repositories gets an
  `epic` per milestone, and a root that is the only repository (no `epic.json`, or one that names only `root`)
  gets one `review-loop` per milestone, with no epic between:
  - The loop's coder and reviewer get the architect's task as it is, so that task carries the numbered criteria
    an epic's architect would write ([by-loop.md](by-loop.md); [by-epic.md](by-epic.md) for a root of several). No
    scout and no second plan run, and the loop's own summary is the milestone's.
  - The task is reviewed before it is built, as an epic's plan is and by the same code (`lib/plan-review.mjs`;
    [Plan review](../epic/README.md#an-epic-phase-by-phase)): Fable 5.2 and Astra 6.2 read each draft in parallel
    against the goal, the roadmap and the code ([plan-review.md](plan-review.md)), the architect's thread revises
    it when a finding blocks and says in `replies` which of those it did not take, two reviews at most. What does not
    block goes with the task to its loop and onto the milestone's issue; a blocking finding that still stands after the
    reviews goes to the owner with the task, and a reviewer that gave no result is named in the architect's `note`. A draft with a question to the owner is
    answered first; a milestone its stand sends back is not planned again, so not reviewed again. In a root of
    several repositories the milestone's task has no review of its own: the epic's plan of it has.
  - The program makes the milestone's branch itself, `milestone/<id>-m<n>` (`-<attempt>` when it is planned
    again), in the program's worktree; the loop is reviewed from `program/<id>`, so its reviewer sees the whole
    milestone.
  - A milestone its stand sends back goes on in the same loop (`continue`), on the same branch and with its
    history, told what the stand showed.
  - `epic.json` may still give the root's loop its `ci`, `coder` and `reviewer`, and name the `roadmap`. Of
    `epic` of the program's input the loop takes `rounds` and `passScore`, `planReviewers` are the reviewers of
    the milestone's task (`[]`: no review), and `approvePlan` puts the reviewed task before the owner, who
    approves it, answers (the architect plans again) or stops.
  - A loop that did not pass in its rounds goes to the owner like any milestone whose build did not pass: merge, drop or
    stop. It gets no more rounds from that question: a stop and `"program": "<id>"` plan it again and go on with
    its work. The loop itself asks the owner when its score stalls with something that affects the work left.
  - The rules of the system (`docs/system/`) reach the loop's sessions by the repository's own pointer, not in
    their prompt: only an epic puts them there.
- **The first milestone is the skeleton**: every repository running together through `stack-up`, on the thinnest
  path through the system.
- **The memory between milestones is the roadmap**, a file of the root that the architect commits: the goal, links to
  the owner's decisions that bound the work ahead (their text is in the root's record of decisions, once), the
  owner's directions to the program still in force, each with what ends it, the
  milestones done as one line each, what still holds for the work ahead, the milestones
  ahead as a short list. Every architect is a new session that reads all of it, so it grows with what is open, not
  with the milestones done: the architect removes a line once it is no longer true or the code says it, and what a
  milestone built is in its issue.
- **The program's branches.** Every repository has `program/<id>`, and each milestone's build starts from it. A
  merged milestone moves those branches forward to the commit its build ended on. `main` is never touched: the owner
  merges the program's branches when they choose.
- **One folder per repository.** Every repository has one worktree of the program, and each milestone is built
  in it, on its own branch (an epic's `epic/<id>`, by `worktrees` of its input; a loop's `milestone/<id>-m<n>`): the milestones follow one another, so one
  folder holds their builds, and a milestone starts on the build cache of the one before. After a merge or a drop
  the folder is back on `program/<id>`; what a milestone left uncommitted goes to a stash named after its branch.
- **A milestone is no release.** What an earlier milestone wrote (a format, stored data, a binary) binds no later
  one, until the goal names a release. An obligation the goal does not state (a compatibility, a migration, a
  guarantee, a supported version) is the owner's to take on: the architects leave it out and name it in `decisions`,
  the plan's reviewers send back a plan that takes one on, and the run puts the program architect's before the
  owner with its `note` (one comment on the program's issue, named after the milestone, and a message to `thread`)
  and goes on.
- **The owner speaks on the program's issue.** The architect of a milestone gets the comments there that no run
  wrote and none has read, of those who may write to the repository (its owner, a member, a collaborator). It takes
  each for what it is. A decision says what holds when the program is over (a choice of the product settled, a
  rule set, an access or a budget given): the architect records it where the root keeps the owner's decisions. A
  direction says what this program is to do ("this first", "QA once more", "milestones of up to 13,000 lines",
  "ten hours without questions", "stop"): the architect carries it out and records it as no decision; one that
  holds beyond the milestone stays in the roadmap until it ends, and one to stop ends the program (`stop` of the
  architect's result; `"program": "<id>"` goes on). An "ok" to the agents' choices is an acceptance, which makes
  none of them the owner's decision. An observation, a hint or a wish it acts on (a fault repaired, a wish
  planned). Its `note` answers them, says what it took each for, and asks what a later milestone needs. Once
  its plan stands, each comment it got is marked with 👀, and no later architect is given it again: what binds the
  work ahead is in the roadmap and the record of decisions. It is how the owner corrects a program that does not stop
  for them. A question that stops the program (the architect's, a milestone to merge) goes to that issue and to the program's thread.
  The owner answers in T3.
- **A milestone built in part.** The epic's architect may plan the first part of a milestone that works end to
  end, and names what it left out (`rest` of its plan). The milestone is merged and closed like any other, with
  what was left out in its closing comment, in its report and before the architect of the next milestone, whose
  issue names the milestone it follows; that one gets a comment with the address of the next. Its stand still
  judges the whole task of the milestone: when it fails, the milestone did not fit one epic, so no epic builds it
  again, and its report says so and names what the epic left out: the workflow's
  plan of the milestone, not its code, needs a look.
- **A stand only when the milestone needs one, and its builds asked for ahead.** The stand comes up when the
  milestone's build passed and its plan has `qa` or `e2e` (or the owner is to look at it). As soon as that build has
  passed, the run asks for the stand's builds by the root's `stack-build`, which returns at once: the images build
  while the end-to-end tests are written, and `stack-up` finds them done or waits for the rest. No other push of
  the program's work builds an image.
- **End-to-end tests are the root's, on the owner's request.** An end-to-end test runs the whole system as it is
  deployed, so no build of a milestone writes or runs one: its loops each know one repository and have no system running. When the
  owner asked for such tests (in the goal, on the program's issue), the architect names in `e2e` of its plan the
  scenarios to write and the tests to run, the fewest that show what was asked. Once the build passed, a review loop
  in the root's worktree, on the milestone's branch, writes the scenarios (key `<run id>/e2e-write-<n>`); it has no
  stand yet. Then the stand comes up and the root's `stack-e2e` runs the tests named on it. A failure goes back to
  that loop with what the tests printed and the stand running (key `<run id>/e2e-fix-<n>-<k>`): a fault of the
  test it repairs, and the tests run once more; a fault of the product it reports, and the milestone is built
  again as after QA. What the tests printed goes on the milestone's issue. A loop that does not pass fails the
  milestone, and what it changed runs on no stand before another loop that passed has had it reviewed (key
  `<run id>/e2e-write-<n>-<k>`). In a root without `stack-up` or without `stack-e2e` the tests are written and the
  milestone counts as not checked. A project of one
  repository is the same case: its root is the whole product.
- **QA uses what was built as its user would, and the milestone is built again until it holds.** When the
  architect gave the milestone something new for a user to see or do on the running system (`qa: true` of its
  plan), its build passed and the end-to-end tests named ran green, QA looks at the same stand. QA, a cheap session,
  goes once through each door the milestone's task opens, the one a user goes through: a page in the browser, a
  command of the product's CLI, a call of its API or MCP server, a script the stand named. Its doors are what
  `stack-up` printed, which it reads from the stand's file; it uses no other login, goes behind the product nowhere
  (no console of a cloud, no tool of a provider), walks no earlier work, provokes no fault and waits for no timer:
  the loops' acceptance tests stay the gate. It says `pass`, `fail` or `blocked` of each check, without looking for why, and
  keeps a file of evidence for it: a picture, or what it sent and what came back, logins masked. Its checks go on
  the milestone's issue; the files they name, and no other, the run pushes to the root's branch
  `qa/<id>/m<n>-<k>`, and each check names its file in the folder too, for the session that reads it next. A QA
  that gave no result, or made no check, checked nothing: the stand could not be checked.
  Every result of the stand is a line of the milestone's report on the program's issue ("On its stand"). When a check fails (or the stand does not
  start, after the loop that repairs its start), and the epic left no `rest`, the milestone is built again from the branch it ended
  on (key `<id>/m<n>/qa<k>`): by a new epic, the issues of the one before closed and its architect told the task,
  what was built and what the stand showed; or by the same loop continued, told what the stand showed. Then the
  stand is checked again, end-to-end tests first.
  After two such builds a milestone its stand still fails did not pass.
- **A stand that could not be checked builds nothing again.** A root has no `stack-up` for the QA or the tests asked
  for, a stack script that exits 75 lacks what no code of
  the repositories gives (an access, a budget, a tool of the host), and QA says `blocked` when it could not look
  and the system is not what stopped it (its browser does not start, a page that is not the system's asks for a
  login). None is a fault of the milestone's work, which is reported "⛔ Not checked". Not every milestone has
  something to show: a refactor, lints, groundwork, a timer, a recovery get no QA.
  The stand the checks left goes down once the owner answered, or at once when they are not asked.
- **A milestone that fell on its stand alone is the next one's to repair.** Its build passed, and its stand failed or
  could not be checked: it is merged unasked, so that the next milestone has the code to repair, and reported for what
  it is ("❌ Not done", "⛔ Not checked") with what the stand showed and what stood in the way, on its issue, on the
  program's and to `thread`. The next architect gets the same in its report, and plans that repair before any new
  scope, with the work of the milestone before checked again: other agents than those who did not manage try. When the
  milestone after it falls so too, the fault is proven and the owner decides. T3's store keeps the last milestone that
  fell (`program/<id>/fell`), so a run given `"program": "<id>"` counts it and tells its architect as well.
- **The owner repairs the cause and has it checked again.** Asked about the second in a row, they may be who can repair it: what failed a milestone on its stand, or kept it from being
  checked, may be a tool this machine lacks, or a few lines they commit on the milestone's branch, in
  its worktree. Besides merge, drop and stop they answer `again`, and take the time they need: the stand goes down,
  comes up and the work is checked once more, their commits included, from its builds on. The two times it may be built
  again are counted over every round (the question of that round is `owner-merge-<n>-again<round>`). A milestone whose
  loops did not pass has no `again`: its stand was not reached.
- **A stopped program goes on with the work begun.** To stop midway, cancel the run of `program`: it ends its build, the
  loops and the stand, and what was built stays. The next run of the program (`"program": "<id>"`) plans the milestone
  that was not merged again, and its build goes on with what is there: the branches of all its attempts, the owner's
  commits on them too, the stash of what a session had not committed, and the last review of each loop
  (`lib/program-left.mjs` puts them under the milestone's task). The first session that writes code in a repository merges
  them into the branch it works on; the loop then reviews the whole. The program's architect starts anew only on the
  owner's word on the issue (`fresh`). What a stop costs is the plan made again and the session it cut off. It is also
  how a changed workflow reaches a program midway ([Changing the workflows](../epic/README.md#changing-the-workflows)).
- **The owner is not asked midway.** A milestone that passed is merged without asking, and the program goes on to
  its goal. The owner decides on a milestone whose build did not pass, on the second in a row that fell on its stand alone, and, when they asked to see the milestones
  (`autoMerge: false`), on each that passed and gives them something to see or try (the architect's `review`; a
  milestone only the agents need, such as groundwork or a refactor, is merged unasked). They decide on the work
  itself, not its code: the stand stays up until they answer (the one the checks left, else brought up for them), with
  what it showed and the worktrees. Merge
  it as it is (the next milestone closes what it left open), drop it, or stop.
- **The architect asks only what blocks the next milestone.** A decision a later milestone needs waits in the
  roadmap, and the run that plans that milestone asks it. A question gives the owner what to decide on: the
  options, what each changes, a recommendation.
- **One run per milestone.** A run starts the next one and ends, so each journal stays short.

## The stand

`stack-up` starts the system from the milestone's worktrees and **returns** (it leaves the services running in the
background). What it prints on stdout is what QA and the owner get: the addresses to open, the logins, what to
know, and each handle QA may use (a CLI, a script). It leaves the addresses and the logins for `stack-e2e` too, in a
place named after `EPIC_ID` that script reads (a file, the running project). Its log goes to stderr, and holds no login. It runs in
the root's worktree with a bare environment: `PATH`, `HOME`, the user, `SHELL`, the locale, `TZ`, `TMPDIR`,
`DOCKER_HOST`, `XDG_RUNTIME_DIR`, and:

| Variable | Value |
|---|---|
| `EPIC_ID` | the name of the milestone's build: the id of its epic, or `<id>-m<n>` of a loop's branch. Everything the stack creates carries it (a compose project, a port range, the data), so the stacks of two epics run at once and `stack-down` removes this one whole |
| `EPIC_ROOT` | the program's worktree of the root, on the milestone's branch |
| `EPIC_REPO_<NAME>` | the program's worktree of each repository (`web-app` becomes `EPIC_REPO_WEB_APP`) |
| `EPIC_EVIDENCE` | the folder where the program's QA saves its evidence, one per stand of the milestone: of it, the files its checks name go to GitHub |

The server's own environment stays out, since it holds the server's secrets and what the stack starts would carry
them: a secret the system needs is the script's own to load.

The program keeps all a stack script printed in `$TMPDIR/stand-<EPIC_ID>/<stand>/`, a folder per stand of the
milestone (`<n>-<k>` of its checks, `<n>` of one brought up for the owner), apart from the evidence: `<script>.out`
(stdout) and `<script>.log` (stderr), files only the server's user reads. The milestone's issue, the owner's question
and every session get the script's exit code and those paths, with the end of what `stack-e2e` printed and of what
a script that failed did;
of `stack-up` the end of its log only, since its output holds the logins and never leaves the server: the owner's
question shows it in T3. The issue and the thread get the file path. QA reads
`stack-up.out` there for its doors.

`stack-build`, `stack-e2e` and `stack-down` run in that folder with that environment; `stack-build` gets the
server's GitHub token besides (`GITHUB_TOKEN`, `GH_TOKEN`), since its push asks for the builds and nothing it
starts outlives it.

- `stack-build` asks for the builds `stack-up` will deploy (it pushes each repository's commit to where its CI
  builds the image) and **returns at once**, without waiting for them. The program runs it as soon as a milestone
  that gets a stand has passed its build, so the builds run while the end-to-end tests are written. `stack-up` does
  not rely on it: started alone, it asks for what is not built and waits.
- `stack-e2e` runs the end-to-end tests against the stand that is up under `EPIC_ID`: the tests its arguments
  name, all of them with none. It starts and stops no stand, and exits non-zero when a test fails; the end of what
  it prints goes on the milestone's issue and to whoever repairs the failure.
- `stack-up` and `stack-e2e` exit 75 when they lack what no code of the repositories gives: an access or a
  credential, a budget, a tool of the host. Any other failure is taken as the work's, and the milestone is built
  again; this one counts as not checked, and is told with the end of what the script printed, which names what is missing
  and where the owner gets it.
- A `stack-up` that fails otherwise is a defect of the root's code that its gate missed. A new review loop in the
  root's worktree (key `<run id>/stand-fix-<n>-<k>`, a few rounds, [stand-red.md](stand-red.md)) gets the end of its
  log, the paths of its files and the line that runs it as the stand does, with the stand's environment alone. It finds the cause, writes first a test in the gate that
  runs the stack script as the stand does (its real entry and shell options) and fails on the commit the start failed
  on, then the fix that turns it green; a test harness that runs the scripts unlike the stand is repaired with it. A
  longer wait, a retry, a step skipped, `|| true` or a looser check is no repair, and the task the reviewer reads
  says so. A cause no code gives it leaves unchanged and reports. When the loop passed and moved the root, what the
  failed start left is stopped and `stack-up` runs once more; a start that still fails counts as above. The loop is
  no build of the milestone again.
- `stack-down` stops the stand and exits 0 once it is gone. One that exits otherwise, or a root that has none, leaves
  the stand up, which the run says on the milestone's issue and in its report; it tries again at its next stop, and a
  cancel does.

A root that has no `stack-up` by then leaves no stand: its program shows the owner none, and a
milestone with QA or end-to-end tests to run is not checked.

## Start a program

```sh
t3 workflow start program --key "<slug>-$(date +%Y%m%d-%H%M)" \
  --input "$(jq -n --arg root /abs/root --arg thread "$T3CODE_THREAD_ID" '{$root, $thread, goal: "PRD.md"}')"
```

The run is followed like an epic's: [Start a run](../epic/README.md#start-a-run).

## The input of `program`

| Field | Default | What |
|---|---|---|
| `root` | | the absolute path of the root repository's checkout: the root of several repositories, or the one repository of the product |
| `goal` | | what to build: the text, or the file of the root that holds it |
| `issue` | one the program opens in the root repository | the address of the program's issue in the root repository: the program reports to it on [GitHub](../epic/README.md#github) |
| `thread` | | the thread that hears of every milestone |
| `autoMerge` | `true` | `false`: show the owner each milestone that passed and has something to see, on its stand, before it is merged |
| `milestones` | `10` | at most this many milestones from this run on. A program holds at most 100 milestones over all its runs: each is a sub-issue of the program's issue, and GitHub refuses a 101st, which ends the run. A goal that needs more is several programs |
| `base` | each checkout's `HEAD` | where the program's branches start |
| `architect` | Opus on `claude-coder` | the program's architect |
| `epic` | | fields of each milestone's `epic` input: `rounds`, its models; a review loop that builds a milestone takes `rounds`, `passScore`, `planReviewers` and `approvePlan` of them |
| `qa` | Terra 6.1 on `codex-coder`, medium | the model of the session that uses on its stand, as a user would, what the milestone built |
| `program` | | the id of a program to go on with, after it reached its limit of milestones, stopped, was cancelled or lost a run to a restart of T3: the run goes on after the last milestone that was merged or dropped, or plans the one that was not again, on its issue, and goes on with the work begun ([GitHub](../epic/README.md#github)). It refuses to start while a run of the program is under way, but for one T3 cannot go on with, which it ends; while a build of that one still works, it refuses too, and the owner waits for the build to end or cancels it (`t3 workflow cancel <run>`, the run the refusal names), then starts again. The id is in the program's issue: the name of its branch, `program/<id>`, and the marker `<!-- t3 program <id> -->` of its body and of each run's comment |
