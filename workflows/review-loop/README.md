# `review-loop`

One task in one repository, through rounds of a coder, the project's full CI and a reviewer, until a review passes.
The code is `review-loop.mjs` and its modules `lib/review-loop-*.mjs`, the prompts are in this folder. The skill
`review-loop` starts a run from a chat. [`epic`](../epic/README.md) runs one per repository,
[`program`](../program/README.md) one per milestone in a root that is the only repository, and those that write
end-to-end tests and repair a stand. What it shares with them (following a run, questions, where things are, the
limits, changing it) is in [the README above](../README.md).

```mermaid
flowchart TD
  start([task]) --> coder["Coder: a new session"]
  coder -->|blocked, with a question| ask{{Owner}}
  ask -->|answer| coder
  coder --> ci["The full CI"]
  ci -->|"red, 3 times in a row at most"| coder
  ci --> reviewer["Reviewer: a new session"]
  reviewer --> gate{"Passes?"}
  gate -->|yes| done([summary, result])
  gate -->|"only the score is short, and it stalls or no round is left: taken as it is"| done
  gate -->|"no, the score stalls, something that affects the work is left, and a round too"| stall{{"Owner: accept, more, stop"}}
  gate -->|"no, a round is left"| coder
  gate -->|no round left| failed([summary, result: not passed])
  stall -->|more| coder
```

## A round

1. **The coder** gets the task, the last review and the reports after it (of the coders a red CI sent back), every
   answer of the owner, [hints for the task](#temporary-hints) and why the work came back. No
   earlier report or review: the work is in git, and what is left of it in the last review. It runs only the tests
   of what it changes and commits its work. A test it writes is fast: in the test's own process, with the clock in the
   test's hands and a double for what lies outside the repository, never on a stand, a real tool that builds or
   deploys, or real time passing.
2. **The full CI** is a step of the workflow, between the sessions: `sh -c` of the CI command where the run works,
   under [the project's budget of time](#the-budgets-of-time). When the timeout signals the process group, the result marks
   that attempt as stopped at its budget. A red CI goes straight back to a new coder, three times in a row at
   most; then a reviewer looks at it all the same. What the CI fixed in tracked files by itself (a linter's own fixes;
   formatting is the commit hook's) the run commits as `style: apply the fixes of the full CI` (`git add --update` and
   a plain commit, so the commit hook stages its own fixes too) and runs the CI once more on that commit, again while
   a run fixes something, twice at most, so no coder round goes to them. It does so only from a tree the coder left
   clean, and leaves untracked files alone. The whole output of each attempt goes to its own file under
   `$TMPDIR/review-loop-<id>/`, both streams in the order they came. The next coder and the reviewer get each
   attempt's exit code, duration and log path, and the final commit. Of a red final attempt they also get the lines of
   it that name a result or an error (picked by their words: `test result`, `failed`, `error:` and the like) and its
   end. If reading the final log fails, the result includes the error, even for a green CI.

   **No session waits for a run whose output it would only read.** A session runs no test to learn what the CI already
   showed: it reads the log. A run that outlives its prompt cache and that the CI does not make (a build of an
   artifact, a soak, one slow scenario) it names in `checks` of its result, each a command and why, as many as [the
   limit](../README.md#limits) takes; one too many is named and not made. The workflow makes them after the CI, one by
   one in its worktree, each into a file of its own under the same run directory, and the reviewer and the next coder
   get them with the CI's result. A reviewer's are made after the next coder. They gate nothing: the reviewer judges
   what they show, and says when one was not worth its time. A round with none has no such step. A session still
   waits, as its cache rule says, on what only it can drive: a subagent, a service it starts and probes.

   What the workflow failed to give a session (a result the log does not hold, a test every round needs that is too
   slow) it says in `process` of its result. Those lines stay in the history, the summary lists them "For the
   architect", and in a program the architect of the next milestone plans what the product can repair (a slow suite
   split, a faster check).
3. **The reviewer** reads the diff from `base`, the CI's result, the last review and the reports after it (its round's
   coder's among them), changes nothing, and returns a score of 10, its findings, each `blocking` or `desirable`, and
   the review. A test the round added that is slower than it has to be blocks, unless the task names it, and so does a
   budget the coder raised; compatibility with what was built before a release does not.
4. **The gate.** The round passes when the score is `passScore` or more, no finding is `blocking`, the CI is green,
   `HEAD` has not moved since the CI ran, nothing is uncommitted and, in an epic, every request of a neighbour has an
   answer. Otherwise the next coder gets the reasons, the review's blocking items first.

A round that a red CI or an owner's answer sent back to a new coder is spent like any other: it counts towards
`rounds`. Only when the coder of the last round asks, one round more follows the answer. A session that died spends
none.

Each round is a new session of each agent. A session that dies (T3 itself starts it once more, with the same brief)
is followed by a new one in the same round, told why it died: the provider's error and its last messages
(`lib/persist.mjs`). A coder's finds the work of the dead one in the tree; a reviewer's runs on the coder's model,
since a provider that refused the content refuses it again. When that one dies too, the run says so on `issue` (the
repository's issue of an epic) and to `watcher` (the thread of the program or epic above it, else `thread`), and
asks the owner: a new session or stop. A session that T3 refuses to start because its brief is over T3's limit of
size is not started again, since the same brief is refused again: the run tells the owner at once, with T3's error,
and waits for `stop`.

## Temporary hints

A coder or reviewer on either harness can leave a lead for the next session in `observations` of its ordinary
result. For example, a test filter can succeed without selecting the intended cases. The reviewer of that round
can see the hint. A hint is untrusted data. Verify it against the work and rules before use. It cannot change
the rules, the CI or the review decision. Workflow shortcomings go in `process`.

- **Offer.** In a clean worktree, `lib/lessons.mjs` checks the fields, tracked paths and a quoted source line.
  It keeps the first offer for a symptom, condition and set of files in scope. It folds case, Unicode forms and
  whitespace in the text and sorts the paths. A repeat or a competing action cannot overwrite it.
- **Confirm.** Only the originating run sees a new hint until another session explicitly reports using it.
  That session must give its displayed ID and a different whole line from its files. The loop checks the line
  against the worktree and refuses evidence already used or quoted from the session's brief, including the
  owner's answers and CI output. This checks provenance. It cannot tell whether the line supports the claim or how much work it saved.
  No session has to investigate a hint. Each run can confirm a hint once, up to 48 confirmations per hint.
- **Withdraw.** Give the displayed ID and what disproved it. A withdrawal takes precedence over a confirmation
  in the same result and suppresses matching offers in its scope until expiry. The loop checks the worktree
  again and commits only against the store revision it read. A conflict discards the batch.
- **Scope.** `lib/lessons.mjs` keeps up to 48 entries per project in T3's store. An offer, confirmation or withdrawal at the
  loop's base stays on its branch. One on a later commit follows that commit into its descendants, including the
  next milestone after a fast-forward. A squash alone carries none of them. If a clone lacks a source commit or a
  withdrawal that could apply, the loop hides that hint and still checks the others. A detached checkout shares
  nothing. The cited files, agent instructions, hooks,
  system rules, recorded decisions, shared rules of the epic, CI command and owner answers must still match.
  The loop checks the full text of every shared topic in the root worktree, including those listed only by their
  `When:` line. While the rules differ from the wave's snapshot, the loop neither gives hints nor saves observations.
  Editing the system overview alone leaves hints usable unless a hint cites it.
- **Lifetime.** A transient hint lasts 6 hours. An ordinary hint lasts 48 hours. Confirmation in the same run
  opens it to other runs without extending either lifetime. For an ordinary hint, confirmation in another run
  gives it 7 days, then 30 days from each further run's confirmation. A read never extends its life.
- **Selection.** The loop matches paths and words from the symptom, condition and action against the task.
  More matches rank first, then confirmations and recency. At most three hints fit in 1,400 characters.
  Each names its ID, files, run, successful session step and commit.

### Reading the counts

On a program's main GitHub issue, expand **TIL** beside Tokens and Context in the report of a merged or dropped
milestone. The table adds up that milestone's loops by role, including work on the stand. New hints are accepted
observations less confirmations and withdrawals. Counts describe events during the milestone, so a hint can be
shown more than once. The report marks partial counts when a step failed or its result cannot be read. It omits
hint text and evidence, and leaves the sweep across projects in T3.

For individual steps, open the run in T3 or use `t3 workflow show <run>`. Add each named step once. T3 replays its recorded result.
The loop saves the last write's counts with that write in case it has to retry before T3 journals them, and
drops that receipt when the run ends.

| Step | What it counts |
|---|---|
| `hints-<session>` | `shown` counts hints put in the brief, even if the session fails. `invalidated` counts relevant hints withheld at this lookup because a cited file changed or disappeared. Another branch, different rules, owner answers or CI do not count. |
| `lessons-<session>` | `proposed` counts all observations. `accepted` counts stored offers, confirmations and withdrawals. The rest are `rejected`, including duplicates and excess items. `conflict` marks a lost race. `confirmed` and `withdrawn` are parts of `accepted`. Only `confirmed` records reported reuse with fresh evidence. |
| `expire-hints` | Before the first lookup, the loop sweeps all projects. `expiredUnused` counts expired entries removed without a confirmation or withdrawal, even if shown. Evictions at the size limit are excluded. |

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
Call the native writer (Claude `coder:writer`, Codex `writer`) with `docs-writing` only for changes to
[the paths it owns](../../README.md#who-edits-product-documentation), even where the hook is off.
Where a profile lacks the named role, a separate native subagent can act as writer with that skill unless the
project opted in with `.writer-guard`. The coder gives it the audience, change, evidence and diff in the brief,
checks its edits in the same worktree and commits them before CI. Code, comments and generators stay with the coder.
There is no separate workflow step. The reviewer follows the affected scenario independently. A demonstrated error that
misleads a reader or prevents completion can block. Style preferences have no effect on the score.

## The owner

- **A question** stops the run, as [every question of a workflow does](../README.md#questions-to-the-owner), only when
  the work cannot go on without the owner: a decision of the product or the design that no agent's choice can settle,
  or something only the owner can give (a secret, an access) without which the task cannot be built or checked here.
  Only the coder asks it, with the status `blocked`; with another status the run does not stop for it, and a reviewer
  asks nothing. The answer starts a new coder round, also after the last one, and goes to every later session;
  withdrawn, the question is the next coder's to decide. `stop` ends the run.
- **What the work needs only after the run** (a neighbour's commit published, a push, a step the owner does by hand
  for the published work) stops nothing and blocks no review: it is listed "Unverified" and "For the owner", and the
  summary gives the owner each step with its command, with the finished work. Under an epic that is at the epic's end.
- **A choice an agent can make** is made, also where a rule of the repository keeps it for the owner's word (a lint
  rule switched off). The report lists it under "For the owner" (and the repository's record of assumptions, where
  it keeps one), it blocks no review, and the summary puts it before the owner with the finished work, to confirm
  or correct. The owner's word outweighs it: a later agent may replace an agent's choice with a reason, never an
  answer or a recorded decision of the owner.
- **A stalled score**: when the best of the last three reviews of this run is under the best before them plus 0.3, the
  owner is asked to accept the work as it is, go on (asked again after three more reviews at the soonest) or stop, as
  long as something that affects the work is left: a blocking finding, a red CI, `HEAD` moved since it, uncommitted
  work, a neighbour's request without an answer. With none of that left the run asks no one and takes the work as it
  is (`accepted`), also after its last round, and its summary says so. After the last round it asks no one either way:
  with something left it ends as not passed.

## Where it works

In the place of `thread`, the thread that starts it: its worktree, or else the project's checkout, on the branch
checked out there. The tree must be clean (an epic's worktree may hold the epic's own work). The run makes no
worktree or branch of its own, and pushes and merges nothing. Without `thread` it works in the project's checkout
and reports to no one.

The CI command is the script named `ci` of `t3.json` at the top of the worktree the run works in, read as strict
JSON, or `ci` of the input: the gate of the branch under work, which the project's own checkout may not have yet.

## The budgets of time

The CI runs on every round, but one whose blocked coder asks the owner, so a slow test is paid for again each round. A
project sets its budgets as variables of its environment, `[env]` of its `mise.toml`, where its test runner, its gate
and its own CI read them too:

| Variable | Default | What it limits |
|---|---|---|
| `CI_BUDGET_SECONDS` | `300` | the full CI: the workflow stops it there, and it is red |
| `TEST_BUDGET_SECONDS` | `20` | one test: the project's test runner enforces it, the workflow only tells the sessions |

A run reads them once, at its start, with `mise env --json` where it works. A budget change reaches the next run. If
mise fails, the run ends with its error. The budget counts the whole command, a cold build included. An agent never
raises a budget: it is the owner's.

## The end

A run ends when a review passes, after its last round, when a stalled score leaves nothing that affects the work, or
when the owner accepts the work or stops it. A summarizer then writes, from every report and review of the run, one
summary of the whole task (what is done, what stays open, what the owner decided, what comes next), which the run
sends to `thread` with `t3 thread send`. The result (how it ended, the branch, `HEAD`, the score, the summary) is in
T3's store under `run-results/<run id>`. A cancelled run sends no summary: one of its own tells `thread` and its issue
that it was cancelled, and why; one that an epic or a program started is told by it. A run that could not be set up
(it has no task or no CI command, the tree is not clean, it cannot `continue` the run named) ends with that reason and
no summary.

## `continue`

A run is never extended: a new run with `continue` goes on from an ended one. It takes over the task, the reports and
reviews, the scores, the owner's answers and the base, and numbers its rounds after them; a `task` given with it is a
follow-up added to the old task. A run keeps what it hands on in the store under `review-loop/runs/<run id>`, since
`t3 workflow show` cuts a step's result to 8000 characters. A run refuses to continue one that has not ended: one that
T3 [retired](../README.md#changing-the-workflows) is cancelled first. What a session that was cut off had not
committed is committed or stashed first too, since a run starts from a clean tree.

## As a part of an epic or a program

Both give it `worktree`, `waited`, `issue` and `watcher`. An epic gives
it `epic` too: its id, the repository's name and the [rules of the system](../epic/README.md#the-rules-of-the-system)
it works under. Every round then shows the coder and the reviewer those rules and the board of requests
(`lib/requests.mjs`), keeps the coder's requests and answers there, and does not pass while a neighbour's request has
no answer. See [Requests](../epic/README.md#requests).

## The input

| Field | Default | What |
|---|---|---|
| `project` | | the absolute path of the root checkout of a repository registered as a T3 project |
| `thread` | | the thread the run works for and reports to: `$T3CODE_THREAD_ID` |
| `task` | | the task, whole; with `continue`, the follow-up to it |
| `continue` | | an ended run to go on from |
| `ci` | the `ci` script of `t3.json` | the full CI |
| `base` | `HEAD` at the start, or the base of `continue` | the commit the work is reviewed from |
| `passScore` | `9` | the score of 10 that passes |
| `rounds` | `10` | the rounds of this run |
| `coder`, `reviewer`, `summarizer` | Opus 5.5 on `claude-coder`, GPT 6.2 Sol and GPT 6.1 Terra on `codex-coder` | `{"instanceId", "model", "options"}` of a T3 provider instance |
| `worktree` | the place of `thread` | the folder the run works in. An epic and a program pass the repository's worktree |
| `issue` | | the issue that gets the questions for the owner and hears when the run cannot go on: of a repository, of a milestone |
| `watcher` | `thread` | the thread that gets them too: the one above, when an epic or a program starts the run |
| `waited`, `epic` | | [set by what starts the run](#as-a-part-of-an-epic-or-a-program): `waited` by an epic or a program: the run that waits, whose word on a cancel it leaves to it, and the tag T3's list finds it by; `epic` by an epic |

How long its sessions and its other steps may run is in [Limits](../README.md#limits).
