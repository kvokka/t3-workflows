# `epic`: one feature in several repositories

How an epic plans a feature from the root repository, builds the interfaces between the repositories and then each
repository's part in its own [`review-loop`](../review-loop/README.md). What it shares with the other workflows (the
idea, following a run, questions, where things are, the limits, changing it) is in [the README above](../README.md).
The code is `epic.mjs` and its modules `lib/epic-*.mjs`, the prompts are in this folder.

## What the root repository provides

`epic.json` at its root names the repositories, by paths relative to the root:

```json
{
  "repos": {
    "root": { "path": ".", "about": "Shared checks and documentation" },
    "api": { "path": "../api", "about": "The HTTP API: accounts, orders" },
    "web": {
      "path": "../web",
      "about": "The web application",
      "coder": { "instanceId": "codex-coder", "model": "gpt-6.3-astra", "options": [{ "id": "reasoningEffort", "value": "high" }] }
    }
  },
  "roadmap": "engineering/roadmap.md"
}
```

| Key | What |
|---|---|
| `repos.<name>.path` | the repository's checkout, whose folder name must be unique among the root and its repositories; `<name>` is what plans, seams and requests call it (`a-z`, `0-9`, `-`, `_`, starting with a letter or a digit) |
| `repos.<name>.about` | one line the architect and the neighbours read |
| `repos.<name>.sharedChecks` | root-relative files and directories the member's gate consumes, e.g. `["checks/jobs"]`. Use literal paths without a trailing slash. Omit for independent gates. |
| `repos.<name>.coder` | the agent for that repository's side of a seam |
| `roadmap` | the roadmap file of `program`; default `engineering/roadmap.md` |

The root and every repository are T3 projects. A repository's full CI is the script named `ci` of its `t3.json`, as
`review-loop` takes it.

Changes to declared inputs or their declarations also run the gate for an unchanged consumer, even
outside the scouted group. A roadmap edit alone adds no checks. Hosted jobs must receive and record
the exact member and root SHAs. Publishing root first makes the commit available but cannot select it
for a queued job. See the shared checks in `~/.agents/skills/project-bootstrap/gates.md`.

An epic needs `epic.json`. [A program](../program/README.md) does not: without it, or with one that names only
`root`, the root is the only repository.

Include the root as `root` with path `.`. Each path names a distinct Git root. Names must also be unique
as stand variables. For example, `api-v2` and `api_v2` both yield `EPIC_REPO_API_V2`. The name `constructor`
is reserved. The root can take a task in its own loop. Outside a loop the architect commits only shared
rules, the map, glossary and owner decisions. The [planning check](../lib/plan-changes.mjs) compares the
accepted snapshot with the original root base. Only regular non-executable Markdown files in
`engineering/system/`, its `rules/` folder and `engineering/decisions.md` can change without a root task.
Other changes need a root loop reviewing from that original base, even when recovered before planning.

### The rules of the system

What binds every repository is the root's, in `engineering/system/` (as the skill `project-bootstrap` lays it out), and
reaches the sessions that build in their prompts, not at their choice:

| File | Who gets it |
|---|---|
| `engineering/system/rules.md`, `engineering/system/overview.md` | every session of a seam, its reviewer, and every coder and reviewer of a loop: whole |
| `engineering/system/rules/<topic>.md`, with a line `When: <the tasks it binds>` | whole, the tasks whose `rules` in the plan name `<topic>`; the others get the `When:` line and the path, and read the file before work that comes under it |

A file supplied in full counts as read. A large [loop brief](../review-loop/README.md#a-round)
may link the wave’s copy of the rules. Read that copy and any applicable topics it lists by reference.

The architect assigns topics to tasks and the plan's reviewers check the assignments. An unknown topic sends
the plan back. A missing or blank condition ends the run before scout selection. Write the whole condition on the `When:` line.
The parser trims surrounding whitespace and leaves later lines in the body.
Each draft without a question needs a clean root on the epic branch. Validation and review use the topics
from the same snapshot. Reviewers get checkout paths and commit IDs for that root and the members.
They read neighbours at those commits even if the main checkouts have moved. Seams receive the snapshot rules. Each wave checks the root again for committed changes.
Shared files must be regular files with the same content in the checkout and the commit.
The accepted plan fixes `rules.md` and every topic. If they change before another wave or at the end,
the epic cannot pass. Start a new epic to review the new rules and their effect on the work.
Changes to `overview.md` alone do not require a new plan.
When the root has no loop, the accepted plan commit remains required through publication. In a root without `engineering/system/` the sessions are told that it keeps no
shared rules. What is the root's alone stays in its own `engineering/` and goes to no other repository. Since
`rules.md` and `overview.md` go whole into every session, the prompts keep them small: the architect, the plan's
reviewers, the milestone's architect and every loop are told that how a feature works goes into the documents of the
repository that owns it.

## An epic, phase by phase

```mermaid
flowchart TD
  start([task at the root]) --> scouts["Scouts<br/>read-only sessions in selected repositories, in parallel"]
  scouts --> plan["Architect: the plan<br/>criteria, a task per repository, the seams"]
  plan -->|an open question| askPlan{{Owner}}
  plan -->|a draft without one| review["Plan review<br/>Fable reads the draft"]
  review -->|blocking findings, 2 reviews at most| plan
  review -->|a blocking finding the architect refuses, or approvePlan| askPlan
  askPlan -->|an answer| plan
  askPlan -->|approved| seams
  review --> seams["Seams in plan order<br/>providers, clients grouped by repository, gaps,<br/>one review per seam, repairs"]
  seams --> loops["A review-loop per repository, in parallel"]
  loops --> board{"Requests<br/>without an answer,<br/>or answers not acted on?"}
  board -->|yes| follow["The loops concerned go on"]
  follow --> board
  board -->|no| done(["summary, result: passed when every loop passed<br/>and each asker received its answer"])
```

The `config` step records a commit for every repository before creating any worktree. It resolves `base`
or each checkout's `HEAD` once. It checks `epic.json` and the shared rules at the root commit and
each project's `t3.json` at its own commit. Commit changes to those files before starting. A local edit or a later change
of branch in a checkout stays out of the epic.

1. **Scouts.** With up to five repositories the epic scouts each one. For larger systems the architect selects
   candidates from the system map and repository descriptions. The workflow checks the selection against
   `epic.json`. The root and each selected repository get a worktree at the recorded commit. With an explicit
   `base`, every repository gets one before selection. A plan that adds a repository gets its scout's findings
   and another planning turn. Each scout reads the worktree its loop will use. It reports whether the repository is involved,
   what it needs from its neighbours, what it provides and what remains unclear. The project map holds
   stable facts about tools, tests and writer duties. Scouts report only constraints affecting this request.
2. **The plan.** The architect works in the root's worktree. It returns the criteria (the acceptance criteria: what
   the owner can check, numbered in the plan), a task and a "done when" per affected repository, and the seams.
   Its first planning brief includes [recurring observations](../review-loop/README.md#temporary-hints)
   from the initially scouted repositories. They stay out of the plan, its reviews and GitHub.
   Each task names the impact on readers. Behaviour has acceptance scenarios, and instructions have a reader
   outcome. The repository that publishes a guide owns its update. What the feature changes for all
   repositories (a rule, the map, the glossary) it commits in the root's worktree, which the others read: the root
   goes first without any queue. Each task names the topics of the [rules of the system](#the-rules-of-the-system) it
   comes under. A question that no repository could settle either goes to the owner, and the same thread of the
   architect plans again with the answer. A draft can ask even when it has no tasks yet. Only a draft without
   an open question goes through validation, additional scouting, review and possible approval.
   `approvePlan` asks the owner to approve the resulting plan. The architect's prompt gives
   it the limits of the run (the loop's CI and review limits, a coder session's time, its own session, and that the coders work
   under the same context budget as it does, which the `context-budget` plugin of the profiles tells each session). It
   sizes each task to at most about 12,000 changed lines with its tests, a task its loop builds in a few rounds,
   ordered so the coders build it piece by piece, and plans a first part that works end to end when the request is
   larger (`rest` names what it left out). It carries forward release and migration requirements for existing
   consumers. It lists proposed new obligations in `decisions` for the owner.
3. **Plan review.** Before the owner sees it and before anything is built, each draft without an open question goes to
   `planReviewers` in the root's worktree. Fable reviews by default. Explicitly selected reviewers work in
   parallel. They check the size of each task against its loop, the criteria, the tasks, a
   spend that a free tool would spare, the seams, and the scope against the request and project policy.
   Each finding is `blocking` (what is built would be wrong, unsafe or not finished) or `desirable`. On a blocking one
   the architect must answer that review before submitting a work plan. In `replies`, give `[]` to accept all
   blocking findings or explain each refusal. A clarification may omit the field and keeps any answer already given.
   A new review sees the previous answer and requires its own if it finds blockers. Two reviews at most (`PLAN_REVIEWS`). One without blockers ends
   them, and the draft after the last one is not reviewed again. A blocking finding the architect refuses with no
   review to follow stands: the owner is asked, with what is disputed, the risk, the reason and the cost as the
   architect gives them, and approves, requests a revision or stops. A separate clarification leaves the dispute open.
   On the last planning turn the owner can approve or stop. An open question then ends planning
   without asking for an answer the architect could no longer use.
   The next proposal still needs that decision if the refusal stands. Reviewers see the owner's answers
   alongside the original request. A finding the architect took asks no one. The
   desirable findings of the last review ask no one: they stand under each repository's task and under the plan on
   the issue. Each enabled round requires at least one valid result. An empty findings list counts.
   The plan names any missing reviewers. If everyone fails, [session recovery](../README.md#limits) handles
   the first configured reviewer in that round. Stopping or withdrawing the question ends the run before
   approval or implementation. Set `planReviewers` to `[]` to skip plan review explicitly.
4. **Seams.** See below.
5. **Loops.** One run of `review-loop` per repository with a task, all at once. The loop's task carries the
   repository's part, the seams as built, the worktrees of the neighbours, the criteria and the owner's request.
   When a loop in this wave fails, the owner can continue it with fresh limits, go on without it or stop.
   On `more`, the epic continues the latest loop with a saved checkpoint. If setup never succeeded, it sends
   the original task and base again. Either way it includes every follow-up since the checkpoint.
   A root loop with unfinished edits can resume on the same branch and commit under the previous
   accepted rules. Its child checks the worktree handoff and ancestry before the coder starts.
   Without an answer the epic goes on. Later waves use the same limits and skip this question.
6. **Requests.** See below.

The epic needs a pass from each loop and a receipt for each answer. Every worktree must be clean
on the epic branch at its expected commit. A task requires its reviewed commit, a root without a
task keeps the accepted plan commit and other repositories without a task keep their starting commits.
The workflow checks these revisions again when storing a pass. If a checkout moved, restore the
expected revision and preserve any other work before retrying the paused step.

A run that ends without cancellation records its result in T3. Once the root has a worktree,
the result includes a summary of the whole epic. With `thread`, T3 also [saves the report](../README.md#start-and-follow-a-run).
Nothing is merged, and nothing is pushed unless the run has an issue: see [GitHub](#github).

### Seams

```mermaid
sequenceDiagram
  participant E as epic (the run)
  participant P as providers
  participant C as consumers
  E->>P: one interface per provider in this batch
  P-->>E: committed contracts
  E->>C: all ready interfaces for each consumer
  C-->>E: clients, checks and gaps per seam
  opt a client lacks something
    E->>P: gaps for that provider
    P-->>E: revised contract
  end
  E->>E: review each seam on every side
  opt the review finds defects
    E->>P: provider fixes
    E->>C: client fixes against the revised contracts
  end
  Note over E,C: finish all batches before starting loops
```

The architect names the provider, consumers and behaviour of each seam. The teams read the code in
each other's worktrees to agree on the shape. The provider commits the interface and stub handlers.
Each consumer builds its client against that commit and reports gaps to the provider.
After each writing phase the epic checks that every writer left a clean checkout on the epic branch
at the previous commit or a descendant. It passes the verified SHA with each contract. The first loop
checks the handoff again at setup and before its coder starts. Review still covers the full diff from
the repository's starting commit, including the seams.

The epic reads seams in plan order. Set `afterPrevious` on a seam that needs earlier work to finish first.
This starts a new batch, as does a repeated provider or a repository switching between serving and using.
The whole batch finishes through repairs before the next starts.

Each epic runs up to four scouts, plan reviewers, seam writers or child starts at once per phase.
A failed seam turn gets its recovery after the first attempts finish. Waiting for a loop takes no start slot.
Providers work in parallel. Then each consumer gets one session for its interfaces in this batch. For example,
with catalog, prices and stock serving both web and mobile, each client team builds its calls together.
Each side receives instructions for its current work and reports the seam number, summary, files and checks.
Only clients report gaps. T3 asks for a corrected answer if any number is missing, repeated or unexpected.

A provider addresses its own gaps. Each seam gets a read-only review comparing the committed code with
each side's reports, test results and outstanding checks. Up to two reviews in a batch run at once.
After all batches, one journal read supplies the timing data for each batch.
The step `seam-<first seam number>-reviews` shows elapsed milliseconds from the first start
to the last finish and the peak number of simultaneous reviews. Missing timing data leaves a failed
measurement in the journal. The epic collects all results in plan order before starting repairs.

Providers fix their defects first. Consumers then fix theirs together per
repository. Each client gets its own open gaps per seam. Before a repair can replace the previous answer,
the client must repeat each gap unchanged or explain its closure in `resolved`. The loop gets the explanations, the latest
provider result and its own client result, including files and checks. The summary gets each contract
once with all its clients. Each gap in the latest client report gets a seam and item id.
The first coder response must request it from that provider under that id or explain in `resolved`
why it is already covered. The reviewer sees the explanations in the report.

Loops replace the stubs and can edit the implementation in the same file as the interface.
Only a request answered `done` permits a change to the external contract, and existing clients must keep working.

Every changed root needs CI at its final commit. The root loop supplies that check when it has a task.
For an architect's commit without a root loop the epic runs `ci` alone. An unchanged root needs no extra run.
Each wave verifies the files and journals its root commit, the rules digest and any change to
the overview. The full rules stay with the plan. A member runs shared checks from a
[temporary checkout of that commit](../review-loop/README.md#as-a-part-of-an-epic-or-a-program).
The loop records the tested pair as `head` and `rootHead`. Before final CI the epic checks the approved
rules against the final root. Changed rules require a new plan. The overview remains informational.
When the root differs, the epic runs that member's CI again on the reviewed commit without a fixer or another
agent session. Independent final checks share the [server CI limit](../README.md#limits).
A failure blocks a pass. A successful result records the final pair.
The epic summary uses the latest report of each loop and the outcome and revision of earlier waves.
A [short successful loop](../review-loop/README.md#the-end) passes its reports directly to this author.
In T3, `loop/<wave>/<repository>` names the wait. Its `/start`, `/snapshot` and `/result` steps
belong to that same pair.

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
  done --> acted: the asker returns a result after seeing the answer
  refused --> acted: the asker returns a result after seeing the answer
  acted --> open: its recipient changes
  acted --> [*]: withdrawn
```

- **The coder returns `requests` every round.** It lists everything its repository still needs. Leaving a request
  out withdraws it. An explicit `[]` withdraws them all. T3 asks the same session to correct an omitted list or an
  ambiguous id. The recipient must be another repository with a task in this epic. T3 asks the coder
  to correct an invalid recipient before the board changes. Each asker uses a distinct id per request across all neighbours. A reply names both `from` and
  `id`. Each request needs nonblank `need` and `why`. Both `done` and `refused` require a nonblank `note`.
  The reviewer checks that each request kept is needed by the code or the reader's task.
- **A reply belongs to the request shown to the coder.** Changing `to` opens a fresh request,
  as does reopening a withdrawn one, even with the same id, while a reworded `need` or `why` leaves the request,
  the wording its recipient saw and its answer in place. A late reply to the old request leaves the new one
  unanswered. A working repository picks it up in its next round.
- **The asker acknowledges the answer it saw** when its coder returns a valid result. The board stores each
  request with its answer, revision and receipt in one atomic update. A change to the answer's status or note
  changes the revision and clears the receipt. Repeating an unchanged request or answer preserves it.
  The loop journals only its incoming and outgoing requests. An unchanged board needs no write.
- **A loop does not pass while a request to it has no answer**: `done` once it is built and committed, or
  `refused` with the reason and what the asker can do instead.
- **After the loops, the run settles the board.** The loops that owe an answer go on first, then those with an
  answer they have not acted on, up to three times. A request still without an answer then fails the
  epic, whose outcome names it; an answer not acted on fails the epic too. A request to a repository that has no
  task in the epic never gets one.
  The epic journals outstanding requests and unseen answers after the build and after each follow-up wave.
  The final decision uses the last of these snapshots.

The architect is not asked: an additive request between two repositories is theirs to settle.

## GitHub

Before publication, including a draft from a stopped build, the epic verifies each worktree's repository,
branch, base ancestry and expected head. A mismatched checkout stops publication.

For a repository whose loop passed, the epic pushes the commit recorded by the loop. Before a member
push can trigger hosted CI, the epic publishes the root commit, even when it is an unchanged local base.
Only repositories with changes need a pull request. The order to merge still follows the seams.
After a pass the PR and owner report show the repository's [reviewed comparison](../review-loop/README.md#before-and-after)
with both product revisions and links pinned to the evidence commit. With `push: false`, the pair stays
private for the caller to publish.

What the workflows share there is in [GitHub](../README.md#github). An epic without `issue` reaches no GitHub: it
leaves branches. With it:

- **The task** is the issue's title and body, when the input has no `task`.
- If the epic stops before it posts a plan, T3 keeps the reason. The epic reports the stop on any issue it could read.
- **Once the plan stands**, it is a comment on the issue, and each repository with a task gets an issue of its own
  as a sub-issue of the epic's, typed "Task": its task, its "done when", the seams it shares. A repository's issue
  is blocked by the issues of the repositories that serve it. When the root alone has a task, there is no
  sub-issue: the epic's issue is that task's, and the plan on it says the same.
- **Where the work stands** is the status of the issues: the epic's is "In progress" from the plan on and "In
  review" once it passed and all required pull requests are ready; a repository's is "In progress" until its pull request
  closes it.
- **At the end**, unless the epic was cancelled, once the plan stood: `epic/<id>` is pushed in the root and in each
  repository where it has commits, with one pull request into the default branch, ready when the epic passed and a
  draft otherwise. A repository's pull request closes its sub-issue, and none closes the epic's issue: no single merge
  of several ends the epic. When the root alone has a task, its pull request closes the epic's issue, which is that
  task's: the owner's merge ends it. One comment on the epic's issue then holds the summary (what is done, what the
  owner owes, then the details), what the plan left for a later epic, the pull requests in the order to merge (a
  serving repository before those that use it, and first of all a root without a task). The run's result names each
  repository's issue and pull request. Repositories that depend on one another stay together in plan
  order, after their outside providers and ahead of their consumers. Only published PRs participate in
  this ordering. Publication failures and skipped repositories appear separately.
- The final comment of a standalone epic records its disposition in a marker. A failed comment pauses
  delivery before the workflow records the result. On `/t3 resume`, a passed marker prevents a replacement
  even on a new T3. If the markers, local result or terminal state disagree, the command leaves the epic
  and its sub-issues alone. Check the final comments and the run journal.
- A repository with no new commits needs no pull request. If a required push or pull request fails,
  resume the paused step. The run keeps the review results and completed deliveries.
- **`push: false`** leaves the branches where they are and opens no pull request.

## Going on after an epic

What an epic built stays on `epic/<id>` in each repository, whatever ended it. `/t3 resume` on its issue goes on with it
with the [saved settings](../README.md#settings-on-resume), including `push: false`, an explicit base and
the original task. The new epic reads the project map at that base and adds the work that every epic
before it on the issue left: the branches, the stashes of unfinished work in epic-created worktrees, the
latest reports and saved owner replies, with links to the full loop histories in T3.
For a clarification the issue links to T3. The question and draft stay there. T3 saves the exchange
when the owner answers, even before the first commit or loop.
Only the next epic's architect and plan reviewers receive this exchange, oldest first. It stays off GitHub.
Without that T3 store, supply the decisions again in `begun.planAnswers` when restarting by hand.
The architect and plan reviewers see all sections. Each scout sees its own. Builders and their reviewers
get the common context, their own section and direct providers. A seam review covers its participants.
Automatic recovery points to the full handoff in the command's `begun` step or the program's `setup` step.
The private handoff
stays separate from the task on GitHub and the summary brief. A retired epic is cancelled first, with its loops; the
sub-issues of the epic before are closed, and its pull requests stay for you to close. The rest of this section is the
way by hand: for an epic without an issue, for other input, or to go on with one repository alone. The epic of a
program's milestone is not gone on from here: [its program does](../program/README.md#going-on-with-a-program).

- **A cancelled epic** ends its loops, records its reason and progress in T3, reports the stop on its issue, closes as not planned
  the open sub-issues it made and leaves any published commits and PRs in place. If cancellation interrupts
  the ready step, the notice lists the PR states and heads. The issue it was given stays open.
- **One that T3 [retired](../README.md#changing-the-workflows)** does none of that: cancel it and each of its loops, or
  let `/t3 stop!` on its issue do it.

The filter `epic/<id>` of T3's list of runs finds the loops of an epic, `m<n>` those of a program's milestone.
Set `epic_run` to the epic run id to list the last loop started for each repository.

```sh
t3 workflow show "$epic_run" --json | jq -r '[.steps[] | select(.name | test("^loop/[^/]+/[^/]+/start$"))] | group_by(.name | split("/")[2])[] | last | "\(.name) \(.result)"'
```

Keep the issue the epic was given: what goes on with the work needs it, and when the root alone has a task it is that
task's issue and there are no sub-issues. The sub-issues an epic made carry `<!-- t3 epic <epic run> <repository> -->`
in their body. Close by hand only those of them, and only those pull requests from `epic/<id>`, that the new work takes
the place of.

**The part of one repository is left** (its loop did not pass, the others are done): a run of
[`review-loop`](../review-loop/README.md#the-input) on the same branch. It is given:

- `project`, the repository's checkout, and `worktree`, its clean worktree on `epic/<id>`. Pass `thread`
  to keep the report under that thread's id in T3.
- For a member with [shared checks](../review-loop/README.md#shared-checks), pass `shared` with the root's
  main checkout and full SHA selected for the remaining work, including when continuing an epic's loop.
- `continue`, the latest loop of that repository with a successful `keep-setup` step. It brings the task, the reports and
  reviews, the owner's answers and the base;
- any custom `ciCycles` or `reviews`, and in `task` as a follow-up,
  those of the [rules of the
  system](#the-rules-of-the-system) and of the neighbours' requests that still bind the work: this loop is shown
  neither.

If no loop saved a checkpoint, start a fresh loop with the
same fields without `continue`, the whole `task` (the repository's part, its "done when", its seams, as the plan has
them) and as `base` the commit the epic started from there, `base` in the result of the step `worktree-<repository>`.

Either loop leaves its commits local. Push the branch only where the epic's work is published and its pull request is
open: the pull request takes the commits in and is yours to mark ready. A cancelled or retired epic, one without
`issue` and one with `push: false` pushed nothing, and their work stays local until you decide otherwise.

**More than that is left:** start a new epic. When starting by hand, supply the private handoff yourself.

- Wait for cancellation cleanup of the epic and its loops before committing unfinished changes. On the issue,
  `/t3 resume` waits for those scripts and looks up the epic branches in Git's worktree list. It claims
  the worktrees before stashing unfinished work in those the epic created. For uncommitted changes in
  a supplied directory or one whose [creator](../README.md#worktree-ownership) cannot be verified, the
  command pauses at `begun` with the directory and changed paths in T3. Commit the work you want to
  carry forward or stash other changes yourself, then resume the command run. If you switched a
  supplied directory to another branch, Git no longer identifies it as the epic's checkout. Inspect
  that directory yourself before resuming.
- Give the whole feature in `task`, or reuse the same `issue` if its title and body describe the whole feature.
  Put shared decisions in `begun.common`. In `begun.repos`, key each text by repository name and list its
  `epic/<id>` branch, commit IDs, stash IDs and applicable decisions.
  The workflow gives recovery instructions to the architect and the sessions that can integrate that work.
- Give `push: false` and `base` again where the ended epic had them. The new epic makes its own sub-issues and pull requests.

**What the plan left out** (`rest`) is the task of another epic, once this one is merged.

## The input

| Field | Default | What |
|---|---|---|
| `root` | | the absolute path of the root repository's checkout |
| `task` | the title and body of `issue` | the feature and the state the owner wants, whole |
| `begun` | | private [earlier work](#going-on-after-an-epic), e.g. `{"common":"Keep CSV","repos":{"api":"Recover export from epic/a1"}}` |
| `issue` | | the address of the epic's issue in the root repository: the run reports to it on [GitHub](#github) |
| `push` | `true` | with `issue`: push the branches and open the pull requests at the end |
| `thread` | | the starting thread id (`$T3CODE_THREAD_ID`) for finding the run and its report |
| `watcher` | `thread` | the thread id for saved question notices. The program passes its `thread` down through the epic to its loops |
| `base` | each checkout's `HEAD` | the branch or commit the epic starts from in the root and every repository of `epic.json`. If one lacks it, the epic stops and names the base and repository |
| `worktrees` | worktrees of its own | supply a clean registered worktree for any repository (`root` for the root). The epic keeps supplied directories and creates its own for omitted names. Each `worktree-<repository>` step records `created`. The epic checks [ownership](../README.md#worktree-ownership) and uncommitted paths before creating or switching branches. A program lends its own worktrees |
| `approvePlan` | `false` | put the architect's plan before the owner |
| `ciCycles`, `reviews` | the loop's own | of each repository's loop |
| `architect`, `scout` | Astra on `codex-coder` and Sonnet on `claude-coder`, both high | model selections with `instanceId`, `model` and optional `options` |
| `seam` | Opus on `claude-coder`, high | builds each side unless that repository sets its own `coder` in `epic.json` |
| `summarizer` | Terra on `codex-coder`, high | writes the epic summary |
| `planReviewers` | Fable on `claude-coder`, high | the reviewers of the plan, a list of models; `[]`: no review |
| `seamReviewer` | Astra 6.3 on `codex-coder`, high | the reviewer of each seam; `null`: no review |
