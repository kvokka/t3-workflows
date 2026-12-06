# Work across several repositories: `program`, `epic`, `review-loop`

Three T3 workflows build on each other. Each one is a run of its own, visible on the Workflows page of T3.

| Workflow | Its unit of work | It starts |
|---|---|---|
| `program` | a goal too large for one go (an MVP, a PRD), milestone by milestone | one `epic` per milestone |
| `epic` | one feature in several repositories at once | one `review-loop` per repository |
| `review-loop` | one task in one repository: rounds of a coder, the full CI and a reviewer | agent sessions |

```mermaid
flowchart TD
  owner([Owner]) -->|"a goal, a PRD"| program
  owner -->|a feature| epic
  owner -->|a task in one repository| loop
  program["program<br/>one run per milestone"] -->|the milestone's task| epic
  epic["epic<br/>plan, seams, QA"] -->|"a repository's part"| loop["review-loop<br/>coder, CI, reviewer"]
  loop -.->|"its end and result"| epic
  epic -.->|"its end and result"| program
```

A workflow of another file is started by its name, in the server (`T3.start`; `startRun` in `lib/shell.mjs`, `child`
in `lib/persist.mjs`), which takes its latest version: the engine's `invoke` takes the definition, and a file that
imports another workflow's file defines that workflow twice, which T3 refuses. The started run gets `parent` in its
input, signals its end there from its `onEnd`, and leaves its result in T3's store under `run-results/<run id>`. T3
does not link a run started so to its parent, so the parent puts the started run's id in its own title while it
waits: a program `m<n> · epic <run id> · <milestone>`, an epic `loops <wave> · <repository> <run id>, … · <task>`
(`t3 workflow show <run id>`). A start that fails is told on the issue and to the watching thread, and the run waits
for the owner to start it again or cancel the run.

## The idea

The repositories of one system are separate, and one of them is the **root**: it holds what they share (the rules,
the map of the system and its glossary, the roadmap) and names them. A feature is given at the root and spreads to the
repositories that have to change.

- **The root sees from above.** Its architect reads the root and a digest of each repository, written by a scout
  there. It gives a repository a state to reach and how that is checked, never how to build it: the details are
  planned where the code is, by that repository's own loop.
- **The hub is code.** The run waits for the loops at no cost in tokens. The architect is a new, short session at
  each point of decision (the plan, a QA report to take apart), fed from what the run gathered. No agent sits
  through the work of the others.
- **Interfaces come first.** Where two repositories meet (a **seam**), the interface is built and committed
  before the loops start, so they build in parallel on agreed code and not on what each guesses of the other.
- **No chat between agents.** A session reads its neighbours' worktrees itself. What it needs a neighbour to do is
  a **request** on the epic's board, which the workflow carries from round to round and from loop to loop.
- **The system is put together last.** A loop builds its repository up to its seams and starts no neighbour to
  try its part against it. The whole runs once every loop has ended, as a step of the run, and what that step
  finds comes back as tasks.
- **Tests hold the behaviour, QA reports.** What the feature must keep doing is held by the acceptance tests each
  repository writes for its part, in its own process: no task asks for a test on the system brought up. QA is no manual testing: it gathers the report of the work, what the running
  system shows for each criterion, in pictures and recordings, for the architect and the owner.
- **A failure is looked into where it happened.** When the report shows something wrong, the running system is
  kept and handed to the architect, who finds the cause on it. Nothing is started again for a guess, and no fix
  goes to a repository blind.
- **Git holds what lasts**: the code, the interfaces, the rules, the roadmap. T3's store is working memory: the
  board of requests, the results of runs, the traps of a repository.

## What the root repository provides

`epic.json` at its root names the repositories, by paths relative to the root:

```json
{
  "repos": {
    "api": { "path": "../api", "about": "The HTTP API: accounts, orders" },
    "web": {
      "path": "../web",
      "about": "The web application",
      "coder": { "instanceId": "codex-coder", "model": "gpt-6.2-sol", "options": [{ "id": "reasoningEffort", "value": "high" }] }
    }
  },
  "roadmap": "docs/roadmap.md"
}
```

| Key | What |
|---|---|
| `repos.<name>.path` | the repository's checkout; `<name>` is what plans, seams and requests call it (`a-z`, `0-9`, `-`, `_`, starting with a letter or a digit) |
| `repos.<name>.about` | one line the architect and the neighbours read |
| `repos.<name>.coder`, `.reviewer` | that repository's own agents, as `{instanceId, model, options}` of a T3 provider instance: a repository may work on another harness than its neighbours |
| `repos.<name>.ci` | its full CI, in place of the script named `ci` of its `t3.json` |
| `roadmap` | the roadmap file of `program`; default `docs/roadmap.md` |

The root and every repository are T3 projects. A repository's full CI is the script named `ci` of its `t3.json`, as
`review-loop` takes it.

The root may name itself, as `root` with the path `.`: it is then a repository of the epic like the others, for the
code it holds (the stack scripts, a shared check), with a scout, a task and a loop of its own, in the root's
worktree. Without that only the architect changes the root, its documents, and no loop reviews what it commits.

The report of QA and the search for a cause both need the system running. Two scripts of the root's `t3.json` do
that:

```json
{
  "scripts": [
    { "name": "stack-up", "command": "./scripts/stack-up.sh" },
    { "name": "stack-down", "command": "./scripts/stack-down.sh" }
  ]
}
```

They are read in the root's worktree of the epic, once the loops have ended: an epic may write them.

### The rules of the system

What binds every repository is the root's, in `docs/system/` (as the skill `house-rules` lays it out), and reaches
the sessions that build in their prompts, not at their choice:

| File | Who gets it |
|---|---|
| `docs/system/rules.md`, `docs/system/overview.md` | every session of a seam, its reviewer, and every coder and reviewer of a loop: whole |
| `docs/system/rules/<topic>.md`, with a line `When: <the tasks it binds>` | whole, the tasks whose `rules` in the plan name `<topic>`; the others get the `When:` line and the path, and read the file before work that comes under it |

The architect gets the list of topics and names those of each task; the plan's reviewers check that. A topic the plan
names and the root lacks sends the plan back; a topic without its `When:` line stops the run. The run reads the files
in the root's worktree before the seams and before each wave of loops, so what the architect commits there, at the
plan or at a triage, reaches the next sessions. A root without `docs/system/` runs as before. What is the root's
alone stays in its own `docs/agents/` and goes to no other repository. Since `rules.md` and `overview.md` go whole
into every session, the prompts keep them small: the architect, the plan's reviewers, the milestone's architect and
every loop are told that how a feature works goes into the documents of the repository that owns it.

`stack-up` starts the system from the epic's worktrees and **returns** (it leaves the services running in the
background). What it prints is what the QA agent gets: the addresses to open, the logins, what to know. It runs in
the root's worktree with a bare environment: `PATH`, `HOME`, the user, `SHELL`, the locale, `TZ`, `TMPDIR`,
`DOCKER_HOST`, `XDG_RUNTIME_DIR`, and:

| Variable | Value |
|---|---|
| `EPIC_ID` | the epic's id. Everything the stack creates carries it (a compose project, a port range, the data), so the stacks of two epics run at once and `stack-down` removes this one whole |
| `EPIC_ROOT` | the root's worktree of the epic |
| `EPIC_REPO_<NAME>` | each repository's worktree of the epic; without `base`, the checkout of a repository that has no task in it (`web-app` becomes `EPIC_REPO_WEB_APP`) |
| `EPIC_EVIDENCE` | the folder of QA's evidence: each run of QA saves its screenshots and recordings in `qa-<n>/` under it |

The server's own environment stays out, since it holds the server's secrets and what the stack starts would carry
them: a secret the system needs is the script's own to load.

A root that has no `stack-up` by then gets no QA: the epic ends when the loops and the requests are settled, and says so.

## An epic, phase by phase

```mermaid
flowchart TD
  start([task at the root]) --> scouts["Scouts<br/>one read-only session per repository, in parallel"]
  scouts --> plan["Architect: the plan<br/>criteria, a task per repository, the seams"]
  plan --> review["Plan review<br/>Fable and Astra read each draft, in parallel"]
  review -->|findings, 2 reviews at most| plan
  review -->|a question, or approvePlan| askPlan{{Owner}}
  askPlan --> plan
  review --> seams["Seams<br/>serving side, then the using sides, then the serving side again, then a review"]
  seams --> loops["A review-loop per repository, in parallel"]
  loops --> board{"Requests<br/>without an answer,<br/>or answers not acted on?"}
  board -->|yes| follow["The loops concerned go on"]
  follow --> board
  board -->|no| up["stack-up"]
  up --> qa["QA: a cheap agent with a browser<br/>reports what each criterion shows"]
  qa -->|pass| down1["stack-down"] --> done([summary, result])
  qa -->|"a failure, no report, or no start"| triage["Architect: triage, the stack still running<br/>the cause of each failure, the repository that owes it"]
  triage --> down2["stack-down"]
  down2 -->|a run of QA is left| waves["Fix waves<br/>the serving side before its users"]
  waves --> board
  down2 -->|no run left| failed([summary with the causes and the fixes named, result: failed])
```

1. **Scouts.** One session per repository of `epic.json`, changing nothing: in its checkout, or with `base` in its
   worktree of the epic, since a checkout may show another state than the one the epic starts from. Each returns whether
   the repository is involved and a digest: what it is, what of the feature lands there, what it needs from the
   others and serves to them, what is unclear.
2. **The plan.** The architect works in the root's worktree. It returns the criteria (what the owner can check
   from outside when the feature is done: they are what QA walks), a task and a "done when" per repository that
   has to change, and the seams. Where the root keeps the criteria the system is accepted by
   (`docs/acceptance.md`), the architect adds the feature's criteria there, and the run uses them under the
   numbers they have there: it gives a criterion no number of its own. What the feature changes for all
   repositories (a rule, the map, the glossary) it commits in the root's worktree, which the others read: the root goes
   first without any queue. Each task names the topics of the [rules of the system](#the-rules-of-the-system) it
   comes under. A question that no
   repository could settle either goes to the owner, and the same thread of the architect plans again with the
   answer. `approvePlan` puts every plan before the owner. The architect's prompt gives it the limits of the run
   (the loop's rounds, a coder session's time, its own session, and that the coders work under the same context
   budget as it does, which the `context-budget` plugin of the profiles tells each session), so it sizes each task
   to what a loop finishes, and plans a first part that works end to end when the request is larger. It adds no
   obligation the request does not state: one it holds to be needed it leaves out and lists in `decisions`, which
   the plan shows "For the owner, left out of the plan".
3. **Plan review.** Before the owner sees it and before anything is built, each draft without an open question goes
   to `planReviewers` (Fable 5.2 on `claude-coder` and Astra 6.2 on `codex-coder`, both on high), in parallel, in
   the root's worktree, changing nothing. They check the size of each task against its loop, the criteria, the
   tasks, the seams, and that the plan takes on no obligation the request does not state. When one asks to revise, the architect's thread gets the findings and plans again, and
   `replies` says what it did not take and why; the next review sees both. Two reviews at most
   (`PLAN_REVIEWS`); a review that all pass ends them, and the draft after the last one is not reviewed again. A
   reviewer that fails counts as no finding. A review takes longer than the architect's prompt cache lives, so while
   it runs a keeper, one turn of the architect's thread, holds a command that waits for the reviews to end: each
   round of it is a request that keeps the cache, and the architect's next session reads its context from the cache
   instead of writing it again. The keeper's turn stays in the architect's context, since a workflow cannot yet
   continue a thread from an earlier turn.
4. **Seams.** See below.
5. **Loops.** One run of `review-loop` per repository with a task, all at once. The loop's task carries the
   repository's part, the seams as built, the worktrees of the neighbours, the criteria and the owner's request.
   When loops of this first wave end without passing, the owner decides: more rounds (the loop's own default), go
   on without them, or stop; unanswered, the run goes on. The later waves (requests, fixes) give a loop 4 rounds
   and ask no one.
6. **Requests.** See below.
7. **QA.** `stack-up`, then one cheap session with a browser: it tries each criterion as a user would, saves
   screenshots and recordings, and says what it saw. It reads no code, looks for no causes and stands in for no
   test. When every criterion holds, the stack goes down and the epic has passed.
8. **Triage.** Whatever else happens (a criterion fails, QA gives no report, the stack does not start), the stack
   is not stopped: the architect, in a new session, gets it as QA left it, with QA's report and evidence, finds
   where each failure comes from, and writes the fixes as tasks in waves, each naming the acceptance test that
   holds the fix. It may send its subagents to read logs and try requests. Only then does `stack-down` run.
   - **A run of QA is left** (`cycles`, default 2): the repositories of a wave work in parallel, as loops that go
     on from their last run; a wave starts when the one before it has ended. Then the requests are settled again,
     and QA runs again on a new start of the system. A triage that names no fix for a repository (the criterion
     asks for what the plan left out, the stack is broken and its scripts belong to no repository of the epic)
     ends the epic as failed.
   - **The system did not start**: no QA ran, so the start takes no run of QA, twice at most. Its triage and its
     fixes go as above, to the repository whose service does not come up or to the root for its scripts, and the
     system is started again. A criterion QA could not check because of how the system was started (a setting, a
     timer) goes the same way, to the repository of the scripts.
   - **None is left**: the epic ends as failed, and the causes and the fixes the architect named go into the
     summary and the result, for the owner and for the run that goes on (a program's next milestone).

At every end a summarizer writes the summary of the whole epic, which the thread that started the run gets, and the
run leaves its result in the store. Nothing is merged, and nothing is pushed unless the run has an issue: see
[GitHub](#github).

### Seams

```mermaid
sequenceDiagram
  participant E as epic (the run)
  participant P as session in the serving repository
  participant C as session in each using repository
  E->>P: what must hold across the seam
  P-->>E: the interface, committed (summary, files)
  E->>C: what the serving side built
  C-->>E: its side, committed, and what it lacks (gaps)
  opt the users lack something
    E->>P: the gaps
    P-->>E: the interface, revised
  end
  E->>E: a reviewer reads every side (Sol)
  opt it finds a side wanting
    E->>P: its fixes
    E->>C: its fixes, against the revised interface
  end
  Note over E,C: the loops start on committed code on both sides
```

The architect names a seam by who serves it, who uses it and what must hold across it: the behaviour each user
needs, not its shape. The serving repository designs the shape, as it defines its interfaces, with stub handlers.
Each using side builds its call against what was committed and reports what it lacks. One writer at a time, each in
its own repository, and the second sees what the first committed: two sides never guess at once. Then one session
of `seamReviewer` (Sol 6.2 on `codex-coder`, high) reads every side in its worktree and names the fixes per side:
the serving side makes its own first, then the using sides theirs, once, with no second review.

The files of a seam are frozen for the loops: they change only for a request that their repository answered
`done`, and then compatibly.

### Requests

While it builds, a repository may find that it needs something from a neighbour. It first reads the neighbour's
worktree: most questions end there. What the neighbour has to *do* is a request.

```mermaid
stateDiagram-v2
  [*] --> open: a coder lists it in `requests`
  open --> open: the next round lists it again
  open --> [*]: a round leaves it out (withdrawn)
  open --> done: the repository asked builds it
  open --> refused: the repository asked refuses, with a reason
  done --> acted: the asker's next round is shown the answer
  refused --> acted: the asker's next round is shown the answer
  acted --> [*]
```

- **A request is declared state, not an event.** Every round the coder returns the whole list of what its
  repository still needs. A request it leaves out is withdrawn. So a session in round four cannot forget what
  round one asked, and a request that is no longer needed goes away by itself. The reviewer checks that each
  request kept is needed by the code.
- **Every round sees the board**: the requests to its repository with its answers, and its own with theirs. A
  repository that is still working picks a request up in its next round.
- **A loop does not pass while a request to it has no answer**: `done` once it is built and committed, or
  `refused` with the reason and what the asker can do instead.
- **After the loops, the run settles the board.** The loops that owe an answer go on first, then those with an
  answer they have not acted on, up to three times. What is still open then is named in the summary.

The architect is not asked: an additive request between two repositories is theirs to settle. It comes in when the
system put together shows a failure.

## A program, milestone by milestone

```mermaid
flowchart TD
  goal([the goal: a text or a file of the root]) --> ms["Architect: bring the roadmap up to date,<br/>detail only the next milestone"]
  ms -->|the goal is reached| fin([done])
  ms --> epic["epic: the milestone, from the branch program/id"]
  epic --> merge{"passed, and not one the owner asked to see?"}
  merge -->|yes| ff["Merge: program/id moves forward to the milestone"]
  merge -->|no| askMerge{{"Owner, on the stand: merge, drop, stop"}}
  askMerge -->|merge| ff
  askMerge -->|drop| next
  askMerge -->|stop| halt([stopped])
  ff --> next["Start the run of the next milestone, with the report of this one"]
  next --> ms
```

- **Nothing is planned whole in advance.** The architect reads the goal, the roadmap and how the milestone before
  ended, and details only the next milestone: a part that works end to end, sized to one epic. When in doubt, the
  architect cuts a milestone smaller, and the one after a milestone that did not pass closes what it left open.
- **The first milestone is the skeleton**: every repository running together through `stack-up`, on the thinnest
  path through the system.
- **The memory between milestones is the roadmap**, a file of the root that the architect commits: the goal, links to
  the owner's decisions that bound the work ahead (their text is in the root's record of decisions, once), the
  milestones done as one line each, what still holds for the work ahead, the milestones
  ahead as a short list. Every architect is a new session that reads all of it, so it grows with what is open, not
  with the milestones done: the architect removes a line once it is no longer true or the code says it, and what a
  milestone built is in its issue.
- **The program's branches.** Every repository has `program/<id>`, and each milestone's epic starts from it. A
  merged milestone moves those branches forward to the commit its epic ended on. `main` is never touched: the owner
  merges the program's branches when they choose.
- **One folder per repository.** Every repository has one worktree of the program, and each milestone's epic builds
  in it, on its own branch `epic/<id>` (`worktrees` of the epic's input): the milestones follow one another, so one
  folder holds their builds, and a milestone starts on the build cache of the one before. After a merge or a drop
  the folder is back on `program/<id>`; what a milestone left uncommitted goes to a stash named after its branch.
- **A milestone is no release.** What an earlier milestone wrote (a format, stored data, a binary) binds no later
  one, until the goal names a release. An obligation the goal does not state (a compatibility, a migration, a
  guarantee, a supported version) is the owner's to take on: the architects leave it out and name it in `decisions`,
  the plan's reviewers send back a plan that takes one on, and the run puts the program architect's before the
  owner with its `note` (one comment on the program's issue, named after the milestone, and a message to `thread`)
  and goes on.
- **The owner speaks on the program's issue.** The architect of a milestone gets the comments there that no run
  wrote and none has read, of those who may write to the repository (its owner, a member, a collaborator), as the
  owner's decisions. Its `note` answers them and asks what a later milestone needs, and it records them where
  the root keeps the owner's decisions, in the commit of the roadmap. Once its plan stands, each comment it got is
  marked with 👀, and no later architect is given it again: that record is where they read what the owner decided. It is how the owner corrects a program that does not stop
  for them. A question that stops the program (the architect's, a milestone to merge) is a comment there too, for
  GitHub to tell the owner; it is answered in T3.
- **A milestone built in part.** The epic's architect may plan the first part of a milestone that works end to
  end, and names what it left out (`rest` of its plan). The milestone is merged and closed like any other, with
  what was left out in its closing comment, in its report and before the architect of the next milestone, whose
  issue names the milestone it follows; that one gets a comment with the address of the next.
- **The owner is not asked midway.** A milestone that passed is merged without asking, and the program goes on to
  its goal. The owner decides on a milestone that did not pass, and, when they asked to see the milestones
  (`autoMerge: false`), on each that passed and gives them something to see or try (the architect's `review`; a
  milestone only the agents need, such as groundwork or a refactor, is merged unasked). They decide on the work
  itself, not its code: the milestone's stand is up until they answer, brought up again from the epic's worktrees
  by `stack-up` (the epic leaves its environment in its result), with the pictures of QA and the worktrees. Merge
  it as it is (the next milestone closes what it left open), drop it, or stop.
- **The architect asks only what blocks the next milestone.** A decision a later milestone needs waits in the
  roadmap, and the run that plans that milestone asks it. A question gives the owner what to decide on: the
  options, what each changes, a recommendation.
- **One run per milestone.** A run starts the next one and ends, so each journal stays short.

## GitHub

Both workflows take `issue`, the URL of an issue in the root repository (`gh` reads no `<owner>/<repo>#<n>`), and then show their work on GitHub.
An epic without it reaches no GitHub; a program without it opens its own issue in the root repository (found again
by its marker, so each run of the program reports to the same one) and goes on without GitHub only when the root is
not there. The root and its repositories belong to one owner there: a sub-issue cannot hang
under an issue of another owner.

An epic with `issue`:

- **The task** is the issue's title and body, when the input has no `task`.
- **Once the plan stands**, it is a comment on the issue, and each repository with a task gets an issue of its own
  as a sub-issue of the epic's, typed "Task": its task, its "done when", the seams it shares. A repository's issue
  is blocked by the issues of the repositories that serve it. When the root alone has a task, there is no
  sub-issue: the epic's issue is that task's, and the plan on it says the same.
- **Where the work stands** is the status of the issues: the epic's is "In progress" from the plan on and "In
  review" once it passed and its pull requests are open; a repository's is "In progress" until its pull request
  closes it. GitHub offers types and statuses to the repositories of an organization; where it has none, the step
  that sets them fails in the journal and holds nothing back.
- **At the end**, whatever it is, once the plan stood: `epic/<id>` is pushed in the root and in each repository
  where it has commits, with one pull request into the default branch, ready when the epic passed and a draft
  otherwise. A repository's pull request closes its sub-issue, and none closes the epic's issue: no single merge
  of several ends the epic. When the root alone has a task, its pull request closes the epic's issue, which is
  that task's: the owner's merge ends it. One comment on
  the epic's issue then holds the summary (what is done, what the owner owes, then the details), what the plan left
  for a later epic, the pull requests in the order to merge (the root, then a serving repository before those that
  use it), what QA found and what the architect found behind it. The run's result names each repository's issue
  and pull request.
- **`push: false`** leaves the branches where they are and opens no pull request.

A program:

- **The program's issue** is the owner's page. One the program opened itself is named after the goal (the first
  heading of the file the goal names) and typed "Epic"; the program's id is in its body, as the name of the branch
  and in the marker, and nowhere in a title. It is "In progress" from the first run until the architect holds the
  goal reached, then "In review": the state of its sub-issues says nothing of it, since the next milestone is
  opened only when it is planned.
- **A milestone** is an issue of the root repository under the program's issue, typed "Feature", "In progress"
  while it is built and "In review" while the owner decides on it. Its epic runs with that issue and
  `push: false`, so the repositories' issues hang under the milestone, and no pull request goes into the default
  branch for a milestone alone: its work lands in `program/<id>`.
- **Two comments per milestone** on the program's issue, each a few lines in groups led by one sign: when it is
  planned, the architect's `note` (💬) and what it left to the owner (🙋), with the addresses of the milestone's
  issue and of the roadmap; when it ends, what was done (✅, or ⚠️ when it did not pass), what the owner owes
  (🙋), what was left for a later milestone (🧩) and the pull requests (🔀). The plan, the whole summary and what
  QA found are on the milestone's issue.
- **A merged milestone** pushes `program/<id>` where it has commits, opens a draft pull request per repository from
  it into the default branch (or brings the open one up to date) and closes the milestone's issue and its
  repositories' issues, each with a comment that names the commit. A dropped one closes them as not planned. A
  pull request lists the program's milestones and says "Closes" for each issue of its repository that a merged
  milestone closed (the milestone's issue in the root, a repository's issue in its own), so GitHub links them; the
  issues are closed already, the word only links them. Under the milestone's report, folded, are the tokens the milestone's sessions spent, by step and model with
  its prompt cache lifetime, and the cache writes that wrote again a context the cache had lost (`rewrite`, an
  expired cache above all: what weighs a short cache against a long one). Under them, folded too, is the context of
  each session, one row a step with its subagents under it: its size at the first call (the system prompt, the brief
  and what the hooks added), at its largest of the model's window, and the compactions. T3 keeps the calls of a
  session for a day or two, so a milestone that waited on the owner longer shows `—` for its early sessions.
  `lib/usage.mjs` counts both from T3's own database for the milestone's run and every run under it, and
  `node ~/.t3/workflows/lib/usage.mjs <runId>` counts any run (an epic, a review loop) the same way by hand.
- **A question to the owner** names the program's issue and its pull requests, the milestone's issue, and for a
  milestone to merge its diff over `program/<id>` (its branch `epic/<id>` is pushed for that), next to its stand.
  The question of a milestone to merge opens with what is decided and why (it did not pass, with its outcome, or
  the owner asked to see it); the summary of its epic, a report, follows under its own heading.
- **The run that ends the program** (the goal reached, the limit of milestones, a stop) brings the pull requests up
  to date: ready when the goal is reached, a draft otherwise. A comment on the program's issue lists them.
- **What closes the program's issue.** The owner, or their merge of the program's pull request when three things
  hold: the architect held the goal reached, the program has one pull request, and it opened the issue itself.
  Only then does the pull request say "Closes"; before that, and with several repositories, it says "Part of", so
  no merge midway and no merge of one repository of several ends the program on GitHub.

Nothing is merged, and the issue a run was given stays open: both are the owner's.

A run that is cancelled cleans up after itself (its `onEnd`), and says so where the owner reads:

- **An epic** cancels its loops, stops the stand it may have up (`stands/<run id>` in T3's store), and puts on its
  issue and to `thread` the reason and where it stood; it closes the sub-issues it made as not planned. Its work
  stays on `epic/<id>`, not pushed.
- **A program's run** cancels its milestone's epic, stops the stand it brought up for the owner, and puts on the
  program's issue what happened and how to go on.
- **A review loop of its own** puts the reason on its issue and to `thread`; one of an epic is told by the epic.

A program that goes on (`"program": "<id>"`) after a milestone that was neither merged nor dropped plans that
milestone again, under its number and on its issue: its epic is `<id>/m<n>.<attempt>`, the issue's title and body
become the new plan's, and a comment there says how the attempt before ended; the issues the attempt before made
are closed as not planned. A run of the program or of its epic that T3 has no version of any more (its server
restarted after the workflow changed, `retired` in `t3 workflow list --json`) never goes on: the run that goes on
cancels it, with the run that waits for it, does what their `onEnd` would (T3 runs none without the version: the
epic's loops cancelled, a stand stopped), and says on the program's issue what it ended and why.

GitHub is reached through `gh`, run in each repository's own checkout, which is how a call finds its repository
(`lib/github.mjs`). A step may run twice and makes nothing twice: what a run made carries a hidden marker
(`<!-- t3 epic <run> <repository> -->`), and a step looks for it, for the branch's open pull request or for the
relation before it writes. An issue that cannot be read ends the run. A plan that cannot be posted and a sub-issue
that cannot be made hold the run, which goes on when resumed. What fails at the end (a push, a pull request) is told in the
final comment and holds nothing back.

## Who decides what

| Decision | Who |
|---|---|
| What the milestone is; what the roadmap says | the program's architect |
| The criteria, which repositories change, what each reaches, where the seams are | the epic's architect |
| What all repositories share (rules, the map, the glossary, the criteria of the system) | the epic's architect, in the root's worktree |
| How a feature works | the repository that owns it, in its own documents |
| The root's own code (the stack scripts, a shared check) | the root's loop, when `epic.json` names `root` |
| The shape of an interface | the repository that serves it |
| How a repository builds its part | its loop: its coder and reviewer |
| Whether a neighbour's request is built or refused | the repository asked |
| What the feature must keep doing | the acceptance tests of the repository that owns it |
| What the running system shows for a criterion | QA, in its report |
| The cause of a failure, and which repository owes the fix | the epic's architect, at triage, on the running system |
| What the product should do; merging; going on when loops or the score stall | the owner |

## Where things are

| What | Where |
|---|---|
| An epic's work | the branch `epic/<id>` of the root and of each repository with a task (with `base`, of every repository), in `~/.t3/worktrees/<repository>/epic-<id>`; a milestone's, in the program's worktrees |
| A program's work | the branch `program/<id>` of the root and of every repository, each with a worktree, `~/.t3/worktrees/<repository>/program-<id>` |
| The board of requests | T3's store, `epic/<id>/requests/`, `answers/`, `seen/` (`t3 workflow store list epic/<id>/`) |
| The result of a run | T3's store, `run-results/<run id>` |
| The stand of an epic, for a cancel to stop it | T3's store, `stands/<run id>` (a program's run: its own run id, while the owner decides) |
| A milestone merged or dropped | T3's store, `program/<id>/m<n>` |
| The epic a program's run started, for its cancel | T3's store, `program-epics/<run id>` |
| [The traps of a repository](../review-loop/README.md#the-traps-of-a-repository), the history a `continue` takes over | T3's store, as `review-loop` keeps them |
| QA's evidence | `$TMPDIR/epic-<id>/qa-<n>/` |
| The runs it starts (`t3 workflow list`) | an epic's loops: `<epic run id>/<wave>/<repository>`, the waves `build`, `build-more-<n>`, `<wave>-requests-<k>`, `<wave>-answers-<k>`, `fix-<turn>-<wave>` (a turn is a start of the system for QA); a program's milestone epic: `<id>/m<n>`, `<id>/m<n>.<attempt>` for a milestone planned again, its next run: `<id>/m<n+1>`; every run of a program carries the tag `program-<id>` (`t3 workflow list --tag program-<id>`) |

`<id>` is the first eight characters of the run's id. An epic that passed and whose branches are all on GitHub
removes the worktrees it made (git refuses one with changes it does not hold, and that one stays). Every other
worktree, a program's, and the branches stay after the run: remove them once the work is merged
(`git worktree remove`, `git branch -d`).

## Start a run

```sh
t3 workflow start epic --key "<slug>-$(date +%Y%m%d-%H%M)" \
  --input "$(jq -n --arg root /abs/root --arg thread "$T3CODE_THREAD_ID" --rawfile task task.md '{$root, $thread, $task}')"

t3 workflow start epic --key "<slug>-$(date +%Y%m%d-%H%M)" \
  --input "$(jq -n --arg root /abs/root --arg thread "$T3CODE_THREAD_ID" \
    --arg issue https://github.com/org/root/issues/12 '{$root, $thread, $issue}')"

t3 workflow start program --key "<slug>-$(date +%Y%m%d-%H%M)" \
  --input "$(jq -n --arg root /abs/root --arg thread "$T3CODE_THREAD_ID" '{$root, $thread, goal: "PRD.md"}')"
```

The run, its loops and their questions are on the Workflows page of T3 ("Needs you"); `t3 workflow show <run>`
prints its steps. A question that stops a run is also a comment on the run's issue, when it has one
(`question` of `lib/github.mjs`), for GitHub to tell the owner; it is answered in T3. An agent step is an ordinary thread, open to read and to steer.

### The input of `epic`

| Field | Default | What |
|---|---|---|
| `root` | | the absolute path of the root repository's checkout |
| `task` | the title and body of `issue` | the feature and the state the owner wants, whole |
| `issue` | | the address of the epic's issue in the root repository: the run reports to it on [GitHub](#github) |
| `push` | `true` | with `issue`: push the branches and open the pull requests at the end |
| `thread` | | the thread that gets the summary: `$T3CODE_THREAD_ID` |
| `watcher` | `thread` | the thread told when a session died twice and the run waits for the owner; a program passes its `thread`, and the epic passes it on to its loops |
| `base` | each checkout's `HEAD` | the branch or commit the epic starts from, the same name in every repository |
| `worktrees` | worktrees of its own | the folder the run works in, per repository (`root` for the root): the epic's branch is checked out in it; a program passes its own |
| `approvePlan` | `false` | put the architect's plan before the owner |
| `rounds`, `passScore` | the loop's own | of each repository's loop |
| `cycles` | `2` | runs of QA; one that did not pass goes to a triage, and each but the last to its fixes. A start of the system that fails is no run of QA |
| `architect`, `scout`, `seam`, `qa`, `summarizer` | Opus and Sonnet on `claude-coder`, Terra on `codex-coder` | `{"instanceId", "model", "options"}`; a repository's own `coder` of `epic.json` builds its side of a seam |
| `planReviewers` | Fable 5.2 on `claude-coder`, Astra 6.2 on `codex-coder`, both high | the reviewers of the plan, a list of models; `[]`: no review |
| `seamReviewer` | Sol 6.2 on `codex-coder`, high | the reviewer of each seam; `null`: no review |

### The input of `program`

| Field | Default | What |
|---|---|---|
| `root` | | the absolute path of the root repository's checkout |
| `goal` | | what to build: the text, or the file of the root that holds it |
| `issue` | one the program opens in the root repository | the address of the program's issue in the root repository: the program reports to it on [GitHub](#github) |
| `thread` | | the thread that hears of every milestone |
| `autoMerge` | `true` | `false`: show the owner each milestone that passed and has something to see, on its stand, before it is merged |
| `milestones` | `10` | at most this many milestones from this run on |
| `base` | each checkout's `HEAD` | where the program's branches start |
| `architect` | Opus on `claude-coder` | the program's architect |
| `epic` | | fields of each milestone's `epic` input: `rounds`, `cycles`, its models |
| `program` | | the id of a program to go on with, after it reached its limit of milestones, stopped, was cancelled or lost a run to a restart of T3: the run goes on after the last milestone that was merged or dropped, or plans the one that was not again, on its issue, told how it ended ([GitHub](#github)). It refuses to start while a run of the program is under way, but for one T3 cannot go on with, which it ends. The id is in the program's issue: the name of its branch, `program/<id>`, and the marker `<!-- t3 program <id> -->` of its body and of each run's comment |

## Limits

- A push that fails stops nothing: its reason stands in the list of pull requests, on the issue and before the owner.
  A branch that adds a file under `.github/workflows/` needs a token with the `workflow` scope.
- An epic without `issue` reaches no GitHub: the run leaves branches.
- A pull request goes into the repository's default branch, also when the run started from another `base`, and the
  branch is pushed to the remote `origin`.
- A program's `goal` is always in its input: its issue is where it reports, not where it reads the goal.
- A milestone that is neither merged nor dropped (a stop) leaves its issues open until the program goes on: the run
  that goes on plans it again on its issue and closes the issues of the attempt before.
- A session learns of a change at a neighbour at the start of its next round, not while it works.
- Every repository of `epic.json` is scouted, also the ones a feature does not touch.
- A request to a repository that has no task in the epic gets no answer; the summary names it.
- A run waits seven days for a run it started; one that has not ended by then is cancelled and counts as not passed.
- An epic that ends with a result after its program's run lost its version to a restart of T3 is planned again by
  the run that goes on: its result is not taken over.
- The agents run with their project's runtime mode: one that waits for approvals makes a session wait for the owner.
- A session that dies is started again, told why; when that one dies too, the run says so on its issue and to the
  watching thread and waits for the owner (`lib/persist.mjs`, "Rounds" of `review-loop/README.md`), and so does a
  run of another workflow that cannot be started. Any other step that fails still pauses the run silently: T3 tells
  no one of a paused run, and resumes it by itself after 5, 20 and 80 minutes; then `t3 workflow resume <run>`.

## Changing the workflows

T3 reloads a changed file by itself, a file of `lib/` too: it reloads every workflow that imports it, under the same
`version`, so a change of `lib/` reaches the unfinished runs at once. One that renames, adds or reorders the steps a
helper makes (`persist`, `child`) changes the body of every workflow that imports it: raise their `version`.
Raise a workflow's `version` when its body changes, and never keep a copy of the old version, in the file or
beside it. While the server runs, T3 takes no change of a file while a run of a version it no longer defines is
unfinished: it says so only in its log ("Some workflow definition changes were not taken") and starts every new run on
the old version, the runs a program starts for itself included. A server that starts again (`pitchfork restart t3`,
or its `watch` when mise installs another T3) takes the new files whole, and the unfinished runs of a version they no
longer define are retired: they never go on, and a cancel runs no `onEnd` of theirs. So a change names, for the
owner, the unfinished runs of the old version (`t3 workflow list`; `t3 workflow show --json <run>` gives `version`),
and that the server is not restarted before they end. A program whose run was retired goes on with
`"program": "<id>"`: the new run ends the retired ones and plans their milestone again ([GitHub](#github)). The prompts are read in the first step of a run:
a change reaches the runs started after it, without a restart, those T3 still starts on an old version too. So a
prompt names no `{{value}}` that an old version does not give (its `fill` would fail the run): what only the new code
has, it adds to the brief itself, after the prompt. `program.mjs` keeps its own copy of the result of
`epic` (`EpicResult`): change both. To try a change without touching the live workflows, copy the files to `~/.t3/workflows` under
other names (the workflow's name, the names it starts others by, its prompts folder, and `lib/` under a new folder
name) and run those.
