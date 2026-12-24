# `review-loop`

A coder pursues one task in one repository. Only finished work with green CI goes to independent review.
The code is `review-loop.mjs` and its modules `lib/review-loop-*.mjs`, the prompts are in this folder. The skill
`review-loop` starts a run from a chat. [`epic`](../epic/README.md) runs one per repository,
[`program`](../program/README.md) one per milestone in a root that is the only repository, and those that write
end-to-end tests and repair a stand. What it shares with them (following a run, questions, where things are, the
limits, changing it) is in [the README above](../README.md).

```mermaid
flowchart TD
  start([task]) --> coder["coder · new session with a goal"]
  coder -->|blocked| ask{{Owner}}
  ask -->|answer| coder
  coder -->|"ci or done"| ci["Full CI outside the session"]
  ci -->|failed or requested feedback| coder
  ci -->|"done, green, clean, requests answered"| reviewer["reviewer · review"]
  reviewer -->|invalid result| reviewer
  reviewer -->|blocking findings or tree changed| coder
  reviewer -->|corrections exhausted| failed
  reviewer -->|passes| done([summary and result])
  ci -->|no progress or limit reached without passing| failed([summary and reason])
  reviewer -->|limit reached without passing| failed
```

## A round

A round begins with a new session of the coder, `CODER` in [the session defaults](../lib/sessions.mjs). The
session is new after every CI cycle by [the owner's decision](../reviews.md#owner-decisions): full CI outlasts
the provider's prompt cache, so a turn in the old thread would pay for its whole context again. A new session
costs less and starts with a small context. Its brief holds the whole procedure of a round, because a loop
also runs in a project that was never bootstrapped. The project's own files add its facts.

The coder gets the task, the last review in full, the latest handoff since that review, the owner's answers,
[hints](#temporary-hints), CI feedback and the reason for the return. A reviewer gets every new report since
that review. On continuation, a saved summary covers earlier rounds up to the next review. Both roles can look
up missing details in the [checkpoint](#continue). The coder uses Codex's `create_goal` for the work up to the
next handoff and sets the goal inside the session, since T3 requires an ordinary message for a structured
result. The workflow acts on the submitted result. The `context-budget` warning is the cue to wrap up.
A hard cutoff before submission follows the [session failure rules](../README.md#limits).

The coder's brief includes the instructions of its provider: [codex.md](codex.md) on `codex-coder`,
[claude.md](claude.md) otherwise. Each names that provider's reason to hand off early. A Codex coder starts subagents with a
fresh context and a brief specific to the assignment. It prefers `helper` for routine work with large inputs.
Both `helper` and [`writer`](#published-text) keep their [configured settings](../../README.md#subagents).
For other native subagents the coder chooses low, medium or high reasoning effort before delegating.
It checks the evidence and resolves any gaps even when a subagent reports success.

When a message exceeds [T3’s limit](../README.md#limits), the loop first shortens log output,
keeping the commit and log paths. If necessary, it links a read-only copy of the wave’s shared rules.
The task, owner answers and blocking findings stay in the message. If the remaining brief still cannot fit,
the session gets a link to the complete original brief and must read it before work.

| Coder status | What happens next |
|---|---|
| `done` | The coder considers the whole task ready. Passing CI on a clean commit opens review once the repository has answered its neighbours. |
| `ci` | The coder needs feedback or is approaching a session limit. It commits a checkpoint and records what remains. A fresh coder gets the result even on green CI and can confirm readiness with `done`. |
| `blocked` | A question goes to the owner. The answer starts a fresh coder without spending a CI cycle or review. |

The coder advances the goal as far as useful work permits. The `context-budget` plugin limits spend
and warns before compaction is needed. At that signal the coder commits a checkpoint even for unfinished
work, records the next action and returns `ci`. Only a real dependency on the owner warrants `blocked`.

The workflow runs suites and lint between sessions: a suite run inside a session spends its context and
outlasts its prompt cache. Keep `gate-guard` enabled. The coder and its subagents can run targeted tests with filters.
Reviewers only read existing evidence.

1. **Full CI** runs in the worktree under [the project's time budget](#the-budgets-of-time).
   Mechanical corrections stay out of a session's context. Commit hooks format the staged files. A project
   with automatic lint fixes declares a separate `ci-fix` script in `t3.json`. It runs on a clean tree,
   stages only its own edits to tracked files and exits zero on success. The loop commits the staged edits
   through ordinary Git hooks and repeats this step on the new SHA, with at most two fix commits per cycle.
   It trusts the project's fixer to select the right edits. A fixer that fails, times out, edits anything
   else, moves HEAD, switches branches, has its commit refused by a hook or does not converge returns its evidence to a fresh coder while cycles remain.
   A dirty handoff skips the fixer and still runs full CI for feedback. Only a stable clean commit can pass,
   and nothing written by full CI is ever auto-committed. Each attempt writes its own
   [log file](../README.md#where-things-are), both streams in the order they came. The next coder and the
   reviewer get each attempt's exit code, duration, log path and commit. After a failed final attempt the
   coder also gets its result and error lines and the end of the log.

   Only the coder can request extra runs in `checks`. For a slow check outside CI, it supplies the command
   and what the result will show. The workflow runs the commands in sequence after CI in the same worktree,
   up to [the limit](../README.md#limits). The next coder and reviewer get the results, log paths and any
   reasons for skipping a check. These runs supply evidence without deciding the verdict.

   What the workflow failed to give a session (a result the log does not hold, a test every round needs that is too
   slow) it says in `process` of its result. Those lines stay in the history, the summary lists them "For the
   architect", and in a program the architect of the next milestone plans what the product can repair (a slow suite
   split, a faster check).
2. **Review** runs in a session of the reviewer, `REVIEWER` in [the session defaults](../lib/sessions.mjs),
   including retries. It checks the whole task, simplifications and prior findings against the diff, tests,
   coder reports and logs. The reviewer gets the current CI and checks plus summaries of recent cycles,
   including those inherited through `continue`. Each result identifies its own revision and flags a dirty or
   changed tree. Earlier results provide context only. Long logs stay in their files. Missing evidence goes
   under "Unverified" and the usual rules for required coverage still apply.

   The review gives [a score](reviewer.md#the-score) out of ten. The score stays by
   [the owner's decision](../reviews.md#owner-decisions): the owner reads it to see quickly where the work
   stands. It is informational and decides nothing. A blocking finding, a changed worktree or a comparison
   the reviewer did not approve for publication sends the task back to a fresh coder and full CI.
   Desirable findings alone start no new cycle.

   T3 asks the same reviewer to correct a score outside 0–10 or a blank finding.
   Each correction belongs to the same review, with no new coder or CI cycle. If T3 exhausts its corrections,
   the loop checks the failed thread is idle and starts one new reviewer session, `reviewer-<round>-fresh`, on the
   same tested commit. If that session gives no valid result either, the loop stops without passing.
   The failed agent step holds the reason. Only valid reviews enter the
   history and update the score.

The final CI attempt must start and end on the same clean commit and original branch. The loop checks the tree
again before review, after review and when recording the verdict. A change at that last check stops the run and
the result names the reviewed commit.

Green CI carries over only on the same clean SHA and branch with unchanged `ci` and `ci-fix` commands.

- The coder confirms readiness with `done`, even on the last cycle. A confirmation runs no new CI.
- The coder may request `ci` once more there. The loop runs the requested checks and keeps the full CI result.
  Another `ci` request there stops the run.
- A green cycle can give the coder one extra turn to answer neighbours before review, even on the last cycle.
  If requests still need answers after that turn on the same candidate, the loop stops and names them.
- A different commit or gate needs a fresh cycle. A return from review always needs fresh CI.
- A different branch at the confirmation stops the loop. Before review it pauses the run: put the checkout
  back on its branch and [resume](../README.md#what-you-see-and-what-to-do).

Within the CI budget a coder can retry a transient failure. If consecutive attempts fail alike, the loop
stops with `no progress`. It compares the member and shared root SHAs, gate commands, phase, exit or timeout,
tree state and an error line without timestamps or durations. A repeated failure to read the same gate also
stops the run. Check the journal and logs, fix the cause and [continue](#continue).

The run counts full CI cycles and reviews separately, and its title shows the counters and the latest score.
Automatic reruns after CI fixes belong to one cycle. An extra attempt after a confirmed session failure stays
on the same model and spends no extra cycle. To count full runs per SHA, group the journal's `ci-<round>`
steps (not `keep-ci-<round>`) whose result has `phase: ci` by `head`. Each after the first on a SHA is a repeat.

## Temporary hints

Hints are the agents' memory between runs: a lead one session leaves so that a later one does not repeat the
same mistake. For example, a test filter can succeed without selecting the intended cases. They stay by
[the owner's decision](../reviews.md#owner-decisions), and an empty store is no reason to remove them.
The code is [`lib/lessons.mjs`](../lib/lessons.mjs). The sessions get [the hint policy](../lib/hints.md) and
[the observation fields](../lib/observations.md).

- **A hint is untrusted data.** A coder or reviewer leaves it in `observations` of its ordinary result. A
  session that gets one verifies it against the work and the rules before use. It cannot change the rules,
  the CI or the review decision. Its text stays out of reports, questions and GitHub. Workflow shortcomings
  go in `process`.
- **Offer, confirm, withdraw.** A new hint reaches every later session it matches, in its own run and in
  others, confirmed or not, and outlives the run that offered it. The owner chose this: waiting for a
  confirmation kept most hints from ever reaching the next run. A session confirms a hint by its displayed ID
  and a whole line from its files as fresh evidence. In the hint's own run one other session can do that,
  while nobody has confirmed it yet. A withdrawal names what disproved it, takes precedence over a
  confirmation and suppresses matching offers until expiry.
- **Scope.** A hint belongs to one project, whichever way a run spells its path. A standalone loop in a root
  shares hints with the loops an epic runs there. One left at the loop's base stays on its branch. One on a
  later commit follows that commit into its descendants, including the next milestone after a fast-forward.
  A squash alone carries none: the owner keeps this while pull requests land as merge commits. A detached
  checkout shares nothing.
- **What invalidates it.** The cited files, the CI command and the instructions the
  session works under must still match: agent instructions, hooks, system and shared rules, recorded decisions
  and the project's guides and reading map (`engineering/reading.toml`). Mark any other binding guide with the Git attribute `t3-rule`,
  for example `CONTRIBUTING.md t3-rule` in `.gitattributes`, and keep it a regular file in this repository.
  Without a development guide at the standard path or files marked this way, the loop checks every `.md` file
  Git lists except the system overview. While the shared rules differ from the wave's snapshot, the loop
  neither gives hints nor saves observations.
- **Lifetime.** A transient hint lasts 6 hours, an ordinary one 48 hours. A confirmation gives an ordinary
  hint 7 days, in its own run as in another, so that what a run found true is there for the runs after it.
  From the second other run on, each confirmation gives 30 days. A read never extends its life.
  A project keeps up to 48 hints.
- **Selection.** A brief gets at most three hints in 1,400 characters, matched against the task, the paths
  changed since the review base, the latest blocking findings and a failed CI or fixer.
- **Planning.** An ordinary hint confirmed by two distinct runs beyond its own can reach the first planning
  brief of the program or epic architect, who may fix a cause in the project or its tools, or propose a
  lasting rule. Nothing becomes a requirement automatically.

### Reading the counts

On a program's main GitHub issue, expand **TIL** beside Tokens and Context in the report of a merged or dropped
milestone. The table adds up that milestone's loops by role, including work on the stand. The heading counts
confirmations with fresh evidence in a different run from the one that offered the hint. Counts describe
events during the milestone, so a hint can be shown more than once. The report marks partial counts when a
step failed or its result cannot be read. It omits hint text and evidence. For a complete report with at
least one appearance, divide `reused` by `shown` to measure cross-run confirmations per appearance.
It cannot measure time saved.

For one run, read these steps in T3 or with `t3 workflow show <run> --json`.

| Step | What it counts |
|---|---|
| `hints-<session>` | `shown`: hints put in the brief, even if the session fails. `invalidated`: relevant hints withheld because a cited file changed or disappeared. |
| `lessons-<session>` | `proposed`: all observations. `accepted`: stored offers, confirmations and withdrawals. `rejected`: the rest, including duplicates and excess items. `confirmed` and `withdrawn` are parts of `accepted`. `reused` is the part of `confirmed` from outside the originating run. `conflict` marks a lost race. |
| `expire-hints` | `expiredUnused`: expired entries removed without a confirmation or withdrawal, even if shown. |

A session with no observations has no `lessons` step. A failed step shows its error in place of counts. The
loop goes on without that read or write.

## What blocks a review

`reviewer.md` holds the rule: an item blocks only when it affects the work (left as it is, the work is wrong, unsafe
or not finished), breaks something named (a "done when" criterion or a rule of the task, a rule of the repository,
what a real user gets on an input that really occurs), is in scope, is shown and not speculated, is one checkable
defect, and asks for no more rigor than the task and the code around it. Everything else is a `desirable` finding or
"Unverified" and does not lower the score. A class of items found again every round is judged once.

## Published text

In every loop the coder checks the effect on readers and edits nested chapters such as `docs/how-to/export/csv.md`.
Call the native Codex `writer` with `docs-writing` only for changes to
[the paths it owns](../../README.md#who-edits-product-documentation), even where the hook is off.
Where a profile lacks the named role, a separate native subagent can act as writer with that skill unless the
project opted in with `.writer-guard`. The coder gives it the audience, change, evidence and diff in the brief,
checks its edits in the same worktree and commits them before CI. Code, comments and generators stay with the coder.
There is no separate workflow step. The reviewer traces the scenario through the instructions, code and
recorded evidence. A demonstrated error that misleads a reader or prevents completion can block. Style
preferences have no effect on the score.

### Before and after

The coder uses [before-after](../../README.md#subagents) directly or assigns the capture to
`helper` on Codex or `coder:helper` on Claude. QA captures the running stand alone.

For a user-visible change the coder saves the same synthetic scenario at the review base and committed
candidate in `$T3CODE_HOME/workflow-files/<run>/comparison/<round>/` (default home `~/.t3`).
The loop checks the SHAs and records the hashes of `before.png` and `after.png`, or `.txt` for plain
output. The reviewer reads both and must explicitly approve the pair for sharing. The result and private
notice carry the pair separately from the report. A standalone loop never pushes it. The
launch skill (`~/.agents/skills/review-loop/SKILL.md`) describes publication from chat.
An epic or program publishes approved pairs on `shots/<branch>/<run>` in each affected repository.
The publisher checks hashes again and verifies the exact files Git committed after hooks. Original
captures stay on the host. A changed file blocks publication.

## The owner

- **A question** stops the run, as [every question of a workflow does](../README.md#questions-to-the-owner), only when
  the work cannot go on without the owner: a decision of the product or the design that no agent's choice can settle,
  or something only the owner can give (a secret, an access) without which the task cannot be built or checked here.
  Only the coder asks it, with the status `blocked`; with another status the run does not stop for it, and a reviewer
  asks nothing. The answer starts a new coder session and goes to every later session;
  withdrawn, the question is the next coder's to decide. `stop` ends the run.
- **What the work needs only after the run** (a neighbour's commit published, a push, a step the owner does by hand
  for the published work) stops nothing and blocks no review: it is listed "Unverified" and "For the owner", and the
  summary gives the owner each step with its command, with the finished work. Under an epic that is at the epic's end.
- **A choice an agent can make** is made, also where a rule of the repository keeps it for the owner's word (a lint
  rule switched off). The report lists it under "For the owner" (and the repository's record of assumptions, where
  it keeps one), it blocks no review, and the summary puts it before the owner with the finished work, to confirm
  or correct. The owner's word outweighs it: a later agent may replace an agent's choice with a reason, never an
  answer or a recorded decision of the owner.

## Where it works

The skill checks the project's checkout policy and pins `worktree` at launch. If changes require a linked
worktree, hand the thread off to one before starting. Without an explicit path, the workflow uses
the thread's worktree or the project checkout. The folder must be a clean Git root on a branch in that repository.
An epic starts each loop at the verified plan or seam commit. Only an epic
[continuing a loop](../README.md#worktree-ownership) from its own checkpoint on that branch can bring
unfinished edits. The run creates no worktree or branch and pushes and merges nothing.

The loop verifies the assigned checkout, branch and ancestry from the base before coding, review and
each additional check. Rewriting away the base fails that check even on a branch of the same name, and the
run pauses at its step.

At setup and before every cycle or confirmation, the loop reads `ci` and optional `ci-fix` from the
candidate commit. Its strict JSON `t3.json` must match the working file. A local or ignored file alone
cannot supply the gate. The loop rereads both commands after each automatic commit, including changes
made by hooks. A standalone run can pass a one-off `ci` input to run only that command without a fixer.

### Shared checks

For a standalone member, pass `shared` from the standalone member check in `~/.agents/skills/project-bootstrap/gates.md`.
Its `--base` selects the root revision independently of the member's worktree HEAD and review base.
Before starting a session the loop verifies the main root checkout, the full root SHA and the member
in that commit's `epic.json`. A continuation rechecks the previous standalone selection unless given
a new one. In an epic the wave supplies its own root commit. To continue its member loop independently,
pass `shared` explicitly.

The member's `ci-fix`, automatic commit hooks, `ci` and requested checks get `EPIC_ROOT` pointing to
a temporary checkout of `EPIC_ROOT_SHA`. A changed or dirty snapshot invalidates the check and
cannot supply reusable CI evidence. The workflow removes the copy after use. The coder gets manual
checkout instructions and gives the writer, helper and other delegates their worktree, root path and
commit, applicable topics and files. The reviewer receives the pinned path and commit.

## The budgets of time

Each CI cycle pays for slow tests. A project sets its budgets in `[env]` of its `mise.toml`, where its test runner,
gate and CI can read them. Elapsed time includes the wait for checkout and CI locks.
Only command execution counts against the budget. A timeout is reported explicitly.

| Variable | Default | What it limits |
|---|---|---|
| `CI_BUDGET_SECONDS` | `300` | the full CI: the workflow stops it there, and it is red |
| `TEST_BUDGET_SECONDS` | `20` | one test: the project's test runner enforces it, the workflow only tells the sessions |

A run reads them once, at its start, with `mise env --json` where it works. A budget change reaches the next run. If
mise fails, the run ends with its error. The budget counts the whole command, a cold build included. An agent never
raises a budget: it is the owner's.

## The end

A run ends when review passes, the owner stops it or the next required check would exceed its limit.
If an interrupt is unconfirmed, the run checks the previous thread before starting another session,
including the summary. A busy or unreadable thread pauses the run and keeps its checkout reserved.
See [worktree ownership](../README.md#worktree-ownership).
For a short first pass under an epic, the epic's own summarizer gets the coder and reviewer reports
directly with the tested commits and a link to the run. The loop keeps the full checkpoint. This path
requires a single round without retries, owner input, recovery, board exchanges, extra checks or process
concerns. A report over 3,000 characters goes to the loop's summarizer in full.

Otherwise a summarizer uses the previous summary, outstanding review, evidence links, owner answers and
rounds since that summary to report what is done, what stays open, what the owner decided and what comes next.
The owner keeps it for every run outside an epic, however short: the summary goes into the notification and
onto GitHub, and a coder's raw report must reach neither.
A run that added no report since that summary starts no summarizer and keeps the summary it inherited, if any.
T3 [saves the report](../README.md#start-and-follow-a-run) under the starting thread id when supplied.
If the summary session fails, the report names its failure class
and links the run. The provider error stays in the journal. The result (how it ended, the branch, `HEAD`, the score, the summary) is in
T3's store under `run-results/<run id>`. The result step rechecks branch, HEAD and cleanliness
after the summary, including on retry. A change stops the run. The result and notification give the
observed revision and explain which revision was reviewed. A cancelled standalone loop records the cancellation
in T3 and reports it on its issue. An epic or program reports cancellation of its own loops. A run that could not be set up
(it has no task or no CI command, the tree is not clean, it cannot `continue` the run named) ends with that reason and
no summary.

## `continue`

A run is never extended: a new run with `continue` goes on from an ended one. It takes over the task, the reports and
reviews with scores, recent CI and check results with log paths, the owner's answers and the base.
The next coder sees the previous attempt’s phase, SHA, exit code, tree state, log path and a short diagnostic
when available. The new run must perform its own CI. Round numbers continue and both budgets start fresh.

The checkpoint is in T3's store under `review-loop/runs/<run id>`. The loop saves each coder report before
asking the owner or waiting for CI, and owner replies, CI, requested checks and reviews as they arrive.
It keeps the full history even when the summarizer needs only new rounds. A failed summary leaves the
previous checkpoint in effect.

An epic or program that restarts can supply a private handoff (`begun`) to the coder and reviewer.
It follows the loop through continuations and stays out of the summary brief.
Standalone follow-ups and the reason for an epic's `more` join the owner's answers. Board updates stay
with the task. Program retries put the latest stand report and repair task in their own section.

A run refuses to continue one that has not ended. Resume a [paused](../README.md#what-you-see-and-what-to-do)
one, and cancel one that T3 retired first. Commit or stash what a cut-off session left uncommitted:
a standalone run starts from a clean tree.

Use the original worktree on its original branch. The loop checks the real paths of the worktree and
Git common directory. A new `base` can only advance from the saved base toward HEAD, as when a
stand repair starts from the previous loop's changes. The loop checks ancestry from that base
throughout the run. Cancellation cleanup finishes before the next loop takes over.

## As a part of an epic or a program

Both give it `worktree`, `waited`, `issue` and `watcher`. A program also gives `branch`, the branch it lends
to a build or a stand repair. A restarted epic or program adds `begun`, and an epic's later waves add `followUps`, see [`continue`](#continue). An epic also supplies the
[shared checks](#shared-checks) and `epic` with its id, the repository's name and the [rules of the system](../epic/README.md#the-rules-of-the-system)
it works under. Every round then shows the coder and the reviewer those rules and the board of requests
(`lib/requests.mjs`), keeps the coder's requests and answers there, and does not pass while a neighbour's request has
no answer. Only the coder receives the board submission rules. T3 requires the whole `requests` list in
an epic coder's result, even when empty. It offers `answers` for incoming requests and `resolved` for
outstanding seam gaps. It asks the same
thread to correct duplicate ids, recipients outside the other repositories with tasks, or replies outside
the incoming list before the workflow updates the board.
See [Requests](../epic/README.md#requests).

## The input

| Field | Default | What |
|---|---|---|
| `project` | | the absolute path of the root checkout of a repository registered as a T3 project |
| `thread` | | the starting thread id (`$T3CODE_THREAD_ID`) for finding the workspace, run and report |
| `task` | | the task, whole; with `continue`, the follow-up to it |
| `continue` | | an ended run to go on from |
| `ci` | the `ci` script of `t3.json` | one-off full CI for a standalone run |
| `shared` | inherited on `continue` | [Standalone member checks](#shared-checks) with `{"root":"<absolute main checkout>", "head":"<full root SHA>"}` |
| `base` | `HEAD` at the start, or the base of `continue` | the commit the work is reviewed from |
| `ciCycles`, `reviews` | see [Limits](../README.md#limits) | full CI cycles across the entire run, including fixes after review, and independent reviews, including the first |
| `summarizer` | `SUMMARIZER` in [the session defaults](../lib/sessions.mjs) | `{"instanceId", "model", "options"}` of a T3 provider instance |
| `worktree` | the place of `thread` | the folder the run works in. An epic and a program pass the repository's worktree |
| `issue` | | the issue that gets the questions for the owner and hears when the run cannot go on: of a repository, of a milestone |
| `watcher` | `thread` | the thread id for saved question notices, passed down from the parent run |
| `waited`, `epic`, `branch`, `begun`, `followUps` | | internal: [set by the run that starts this one](#as-a-part-of-an-epic-or-a-program). Leave them out when you start a run by hand |

How long its sessions and its other steps may run is in [Limits](../README.md#limits).
