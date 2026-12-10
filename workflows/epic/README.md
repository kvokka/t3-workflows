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
| `repos.<name>.path` | the repository's checkout, whose folder name must be unique among the root and its repositories; `<name>` is what plans, seams and requests call it (`a-z`, `0-9`, `-`, `_`, starting with a letter or a digit) |
| `repos.<name>.about` | one line the architect and the neighbours read |
| `repos.<name>.coder`, `.reviewer` | that repository's own agents, as `{instanceId, model, options}` of a T3 provider instance: a repository may work on another harness than its neighbours |
| `repos.<name>.ci` | its full CI, in place of the script named `ci` of its `t3.json` |
| `roadmap` | the roadmap file of `program`; default `docs/roadmap.md` |

The root and every repository are T3 projects. A repository's full CI is the script named `ci` of its `t3.json`, as
`review-loop` takes it.

An epic needs `epic.json`. [A program](../program/README.md) does not: without it, or with one that names only
`root`, the root is the only repository.

The root may name itself, as `root` with the path `.`: it is then a repository of the epic like the others, for the
code it holds (the stack scripts, a shared check), with a scout, a task and a loop of its own, in the root's
worktree. Without that only the architect changes the root, its documents, and no loop reviews what it commits.

### The rules of the system

What binds every repository is the root's, in `docs/system/` (as the skill `project-bootstrap` lays it out), and
reaches the sessions that build in their prompts, not at their choice:

| File | Who gets it |
|---|---|
| `docs/system/rules.md`, `docs/system/overview.md` | every session of a seam, its reviewer, and every coder and reviewer of a loop: whole |
| `docs/system/rules/<topic>.md`, with a line `When: <the tasks it binds>` | whole, the tasks whose `rules` in the plan name `<topic>`; the others get the `When:` line and the path, and read the file before work that comes under it |

The architect gets the list of topics and names those of each task; the plan's reviewers check that. A topic the plan
names and the root lacks sends the plan back; a topic without its `When:` line ends the run with that reason. The run
reads the files in the root's worktree before the seams and before each wave of loops, so what the architect commits
there, at the plan, reaches the next sessions. In a root without `docs/system/` the sessions are told that it keeps no
shared rules. What is the root's alone stays in its own `docs/agents/` and goes to no other repository. Since
`rules.md` and `overview.md` go whole into every session, the prompts keep them small: the architect, the plan's
reviewers, the milestone's architect and every loop are told that how a feature works goes into the documents of the
repository that owns it.

## An epic, phase by phase

```mermaid
flowchart TD
  start([task at the root]) --> scouts["Scouts<br/>one read-only session per repository, in parallel"]
  scouts --> plan["Architect: the plan<br/>criteria, a task per repository, the seams"]
  plan --> review["Plan review<br/>Fable and Astra read each draft, in parallel"]
  review -->|blocking findings, 2 reviews at most| plan
  review -->|a question, a blocking finding that stands, or approvePlan| askPlan{{Owner}}
  askPlan --> plan
  review --> seams["Seams<br/>serving side, then the using sides, then the serving side again, then a review"]
  seams --> loops["A review-loop per repository, in parallel"]
  loops --> board{"Requests<br/>without an answer,<br/>or answers not acted on?"}
  board -->|yes| follow["The loops concerned go on"]
  follow --> board
  board -->|no| done(["summary, result: passed when every loop passed<br/>and every request has an answer"])
```

1. **Scouts.** One session per repository of `epic.json`, changing nothing: in its checkout, or with `base` in its
   worktree of the epic, since a checkout may show another state than the one the epic starts from. Each returns
   whether the repository is involved and a digest: what it is, what of the feature lands there, what it needs from
   the others and serves to them, what is unclear.
2. **The plan.** The architect works in the root's worktree. It returns the criteria (the acceptance criteria: what
   the owner can check when the feature is done, each naming the acceptance scenario that holds it), a task and a
   "done when" per repository that has to change, and the seams. Where the root keeps the criteria the system is
   accepted by (`docs/acceptance.md`), the architect adds the feature's criteria there, and the run uses them under
   the numbers they have there: it gives a criterion no number of its own. What the feature changes for all
   repositories (a rule, the map, the glossary) it commits in the root's worktree, which the others read: the root
   goes first without any queue. Each task names the topics of the [rules of the system](#the-rules-of-the-system) it
   comes under. A question that no repository could settle either goes to the owner, and the same thread of the
   architect plans again with the answer. `approvePlan` puts every plan before the owner. The architect's prompt gives
   it the limits of the run (the loop's rounds, a coder session's time, its own session, and that the coders work
   under the same context budget as it does, which the `context-budget` plugin of the profiles tells each session). It
   sizes each task to at most about 12,000 changed lines with its tests, a task its loop builds in a few rounds,
   ordered so the coders build it piece by piece, and plans a first part that works end to end when the request is
   larger (`rest` names what it left out). It adds no obligation the request does not state: one it holds to be needed
   it leaves out and lists in `decisions`, shown "For the owner, left out of the plan".
3. **Plan review.** Before the owner sees it and before anything is built, each draft without an open question goes to
   `planReviewers` (Fable 5.2 on `claude-coder` and Astra 6.2 on `codex-coder`, both on high), in parallel, in the
   root's worktree, changing nothing. They check the size of each task against its loop, the criteria, the tasks, a
   spend that a free tool would spare, the seams, and that the plan takes on no obligation the request does not state.
   Each finding is `blocking` (what is built would be wrong, unsafe or not finished) or `desirable`. On a blocking one
   the architect's thread gets the findings and plans again, and `replies` says which of the blocking ones it did not
   take and why; the next review sees both. Two reviews at most (`PLAN_REVIEWS`); one without a blocking finding ends
   them, and the draft after the last one is not reviewed again. A blocking finding still stands when the last review
   holds it for the second time, or the architect refuses it and no review follows: the owner is asked, with the
   finding, the reply and the plan, and approves, answers or stops. The desirable findings of the last review ask no
   one: they stand under each repository's task and under the plan on the issue. A reviewer that gives no result, and
   a review in which none did, which is no review, are named under the plan, in the run's log and before the owner,
   and the run goes on. While a long review runs, the architect's thread is kept warm (`lib/plan-review.mjs`).
4. **Seams.** See below.
5. **Loops.** One run of `review-loop` per repository with a task, all at once. The loop's task carries the
   repository's part, the seams as built, the worktrees of the neighbours, the criteria and the owner's request.
   When loops of this first wave end without passing, the owner decides: more rounds (the loop's own default), go
   on without them, or stop; unanswered, the run goes on. The later waves (requests) give a loop 4 rounds
   and ask no one.
6. **Requests.** See below.

The epic passes when its loops pass and no request is left without an answer. At every end, once the root has its
worktree, a summarizer writes the summary of the whole epic, which the thread that started the run gets, and the run
leaves its result in the store. Nothing is merged, and nothing is pushed unless the run has an issue: see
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

The architect names a seam by who serves it, who uses it and what must hold across it: the behaviour each user needs,
not its shape. The serving repository designs the shape, as it defines its interfaces, with stub handlers. Each using
side builds its call against what was committed and reports what it lacks. One writer at a time, each in its own
repository, and the second sees what the first committed: two sides never guess at once. Then one session of
`seamReviewer` (Sol 6.2 on `codex-coder`, high) reads every side in its worktree and names the fixes per side: the
serving side makes its own first, then the using sides theirs, once, with no second review. What a using side still
lacks then goes with the seam to the loops, where its repository makes it a request.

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
  repository still needs. A request it leaves out is withdrawn. So a later session cannot forget what
  an earlier one asked, and a request that is no longer needed goes away by itself. The reviewer checks that each
  request kept is needed by the code.
- **Every round sees the board**: the requests to its repository with its answers, and its own with theirs. A
  repository that is still working picks a request up in its next round.
- **A loop does not pass while a request to it has no answer**: `done` once it is built and committed, or
  `refused` with the reason and what the asker can do instead.
- **After the loops, the run settles the board.** The loops that owe an answer go on first, then those with an
  answer they have not acted on, up to three times. A request still without an answer then fails the
  epic, whose outcome names it; the summary names an answer not acted on too. A request to a repository that has no
  task in the epic never gets one.

The architect is not asked: an additive request between two repositories is theirs to settle.

## GitHub

What the workflows share there is in [GitHub](../README.md#github). An epic without `issue` reaches no GitHub: it
leaves branches. With it:

- **The task** is the issue's title and body, when the input has no `task`.
- **Once the plan stands**, it is a comment on the issue, and each repository with a task gets an issue of its own
  as a sub-issue of the epic's, typed "Task": its task, its "done when", the seams it shares. A repository's issue
  is blocked by the issues of the repositories that serve it. When the root alone has a task, there is no
  sub-issue: the epic's issue is that task's, and the plan on it says the same.
- **Where the work stands** is the status of the issues: the epic's is "In progress" from the plan on and "In
  review" once it passed and its pull requests are open; a repository's is "In progress" until its pull request
  closes it.
- **At the end**, whatever it is, once the plan stood: `epic/<id>` is pushed in the root and in each repository where
  it has commits, with one pull request into the default branch, ready when the epic passed and a draft otherwise. A
  repository's pull request closes its sub-issue, and none closes the epic's issue: no single merge of several ends
  the epic. When the root alone has a task, its pull request closes the epic's issue, which is that task's: the
  owner's merge ends it. One comment on the epic's issue then holds the summary (what is done, what the owner owes,
  then the details), what the plan left for a later epic, the pull requests in the order to merge (a serving
  repository before those that use it, and first of all a root without a task). The run's result names each
  repository's issue and pull request.
- **`push: false`** leaves the branches where they are and opens no pull request.

## Going on after an epic

An epic has no `continue`. What it built stays on `epic/<id>` in each repository, whatever ended it. A cancelled one
ends its loops, says on its issue and to `thread` why and where it stood, closes the issues it made as not planned and
pushes nothing. One that T3 [retired](../README.md#changing-the-workflows) cannot do that by itself: cancel it and
each loop of it that has not ended (`t3 workflow list`), and close its issues by hand.

- **The part of one repository is left** (its loop did not pass, the others are done): a run of `review-loop` with
  `continue` (the last run of that loop, the result of the last step `loop-<wave>-<repository>/start` in
  `t3 workflow show <run> --json`), `worktree` (its worktree of the epic, clean), and the `ci`, `coder` and `reviewer`
  that `epic.json` gives the repository, builds on the same branch. It knows no board of requests. Push the branch
  afterwards: the pull request the epic opened takes it in, and is yours to mark ready.
- **More than that is left:** start a new epic with the same `task` or `issue`, and say under the task what is begun:
  the branch `epic/<id>` of each repository, where what a session had not committed is committed first. The plan gives
  each of those repositories a task, and the first session that writes code there merges that branch into the new one
  before anything else (the architect in a root without a task); the loops then review the whole.
  `lib/program-left.mjs` has the words a program tells its builds the same in. With an `issue`, give the `task` too:
  the issue's body does not say what is begun. The new epic opens its own issues and pull requests: close those the
  ended one left open.
- **What the plan left out** (`rest`) is the task of another epic, once this one is merged.

## The input

| Field | Default | What |
|---|---|---|
| `root` | | the absolute path of the root repository's checkout |
| `task` | the title and body of `issue` | the feature and the state the owner wants, whole |
| `issue` | | the address of the epic's issue in the root repository: the run reports to it on [GitHub](#github) |
| `push` | `true` | with `issue`: push the branches and open the pull requests at the end |
| `thread` | | the thread that gets the summary: `$T3CODE_THREAD_ID` |
| `watcher` | `thread` | the thread that hears each question for the owner. A program passes its `thread`, and the epic passes it on to its loops |
| `base` | each checkout's `HEAD` | the branch or commit the epic starts from, the same name in every repository of `epic.json`: one that lacks it pauses the run |
| `worktrees` | worktrees of its own | the folder the run works in, per repository (`root` for the root): the epic's branch is checked out in it; a program passes its own |
| `approvePlan` | `false` | put the architect's plan before the owner |
| `rounds`, `passScore` | the loop's own | of each repository's loop |
| `architect`, `scout`, `seam`, `summarizer` | Opus and Sonnet on `claude-coder`, Terra on `codex-coder` | `{"instanceId", "model", "options"}`; a repository's own `coder` of `epic.json` builds its side of a seam |
| `planReviewers` | Fable 5.2 on `claude-coder`, Astra 6.2 on `codex-coder`, both high | the reviewers of the plan, a list of models; `[]`: no review |
| `seamReviewer` | Sol 6.2 on `codex-coder`, high | the reviewer of each seam; `null`: no review |
