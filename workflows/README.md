# The T3 workflows: `program`, `epic`, `review-loop`

Each workflow runs independently on the Workflows page. See [program](program/README.md),
[epic](epic/README.md) and [review-loop](review-loop/README.md) for their inputs and phases.

| Workflow | Its unit of work | It starts |
|---|---|---|
| `program` | a goal too large for one go (an MVP, a PRD), milestone by milestone | per milestone one `epic`, or one `review-loop` where the root is the only repository |
| `epic` | one feature in several repositories at once | one `review-loop` per repository |
| `review-loop` | one task in one repository: a coding goal, full CI feedback and independent review | agent sessions |

| The work | Several repositories | One repository |
|---|---|---|
| a goal built milestone by milestone | `program`, an `epic` per milestone | `program`, a `review-loop` per milestone |
| one feature, one task | `epic` | `review-loop` |

```mermaid
flowchart TD
  owner([Owner]) -->|"a goal, a PRD"| program
  owner -->|a feature| epic
  owner -->|a task in one repository| loop
  program["program<br/>one run per milestone, its stand: end-to-end tests, QA"] -->|the milestone's task| epic
  program -->|"the milestone's task, where the root is the only repository"| loop
  epic["epic<br/>plan, seams, loops"] -->|"a repository's part"| loop["review-loop<br/>coder, CI, reviewer"]
  loop -.->|"its end and result"| epic
  epic -.->|"its end and result"| program
  loop -.->|"its end and result"| program
```

A program starts its next milestone independently. For a build or loop, the parent reserves the workflow
and exact key before `T3.start`, then saves the run id. A lost reply can be recovered by that pair.
Each child has a row in **All runs**. It passes only when its run completed and its stored disposition
is `passed`. A cancelled build ends the program even if it already saved a result.

The wait checks parent cancellation every five seconds. Siblings share that check and a paginated lookup by wave key.
After two identical reads of status, title and detail with every unfinished child waiting or paused, child lookups
run every 30 seconds until a change or cancellation. Progress goes directly to the journal observer.
Cancellation also checks reservations for children whose wait never began. The parent waits for cleanup
before reusing a checkout. `T3.invoke` alone cannot provide the child id for this check.

## Worktree ownership

`lib/ownership.mjs` reserves each checkout atomically in T3's store under `worktrees<absolute real path>`.
A replay or pause keeps the claim. Leave it alone until the run finishes. The store cannot prevent edits by hand or from another server.
Project scripts and Git edits take an additional `flock` on the checkout directory. If the worker dies, a replay
waits for the old command to finish before starting its own time budget. Stand cleanup locks the original checkout
even when running from a snapshot. Services started by the script do not inherit this lock.

A checkout created by a workflow also carries `t3-workflow` in its private Git directory. It identifies the
creator (the full epic run id or the program branch) and the original path. A writer claim alone does
not grant permission to remove a checkout or stash someone else's changes. If a different checkout
occupies the expected path, save your work and free that path and branch before retrying.

A program or epic lends a tree to the child it waits for. The child checks its reservation before setup.
If the parent loses the start reply, the child waits until a retry records its exact run ID for that
workflow and key. Another run cannot use the reservation.
The tree returns to the parent when the child finishes. A program hands off its trees before the next milestone.
On cancellation `cancellation/<run id>` records `draining` after closing the handoff and `idle` after checking
children and agents. Recovery rechecks both after T3 exhausts its retries. Even after submission, T3 must
show a terminal thread with no active turn or background tasks. A command can outlive the worker and the
`idle` record. A new owner waits for the checkout lock. The loop then verifies the repository, branch,
ancestry and uncommitted paths before starting the coder. Recovery can retry stand cleanup even if notification
failed. Each stand blocks reuse until its stop succeeds. Inspect `t3 workflow show <run>`.

## Preparing a project

Invoke `$project-bootstrap` explicitly in the main Codex client or `/project-bootstrap` in Claude.
Both read one directory. The Codex skill links to the Claude source, including on hosts that otherwise
skip Claude settings. Codex's `agents/openai.yaml` sets `allow_implicit_invocation: false`. Claude uses
`disable-model-invocation`. This keeps the skill out of the model's default prompt while leaving it in
the user's picker. The files remain readable. Profile-level skill controls are separate.

For an existing project the owner keeps its structure, decisions, supported upgrades, CI and budgets.
Record release and migration policy with its decisions. Link to the stable map of areas, tasks, test filters
and writer responsibilities from the project's instructions. Scouts report how the current request affects
these areas. Keep `.writer-guard` opt-in.

Run `node ~/.t3/workflows/lib/project.mjs` in the root or its linked worktree. Follow
`~/.agents/skills/project-bootstrap/gates.md` for working copies, handoff, continuation and registration.
Bootstrap compares working inputs, including ignored files, with the selected commits and warns about
missing `sharedChecks` paths. `--launch epic` and `--launch program` check committed inputs directly.
For a [standalone loop](review-loop/README.md#shared-checks) use `--member <worktree> --base <root ref>`.

## The idea

The repositories of one system are separate, and one of them is the **root**: it holds what they share (the rules,
the map of the system and its glossary, the roadmap) and names them. A feature is given at the root and spreads to the
repositories that have to change.

- **The root sees from above.** Its architect gives a repository a state to reach and how that is checked, never how
  to build it: the details are planned where the code is, by that repository's own loop.
- **The hub is code.** A run waits for the runs it started at no cost in tokens. No agent sits through the work of
  the others.
- **Interfaces come first.** Where two repositories meet (a **seam**), the interface is built and committed
  before the loops start, so they build in parallel on agreed code and not on what each guesses of the other.
- **No chat between agents.** A session reads its neighbours' worktrees itself. What it needs a neighbour to do is
  a **request** on the epic's board, which the workflow carries from round to round and from loop to loop.
- **Tests hold the behaviour.** What the work must keep doing is held by the acceptance tests each repository writes
  for its part, in its own process, and the full CI of its loop runs them: no repository's part asks for a test on the
  system brought up, and nobody walks the criteria by hand.
- **The system is put together by the program.** An epic and the loops of its repositories know no stand. A program
  brings the [stand](program/README.md#the-stand) of a milestone up after its build, where QA or an end-to-end test is
  to run on it, and has the end-to-end tests the owner asked for written, and repaired on that stand, by a loop of the
  root.
- **A run goes on by itself.** The owner is asked only when a failure is proven or the work needs what only they can
  give, and merging into the default branch is always theirs.
- **Git and GitHub hold what lasts**: the code, the interfaces, the rules, the roadmap; on the issues, what was planned,
  merged and left out. A program or an epic is gone on with from there, also in a new T3. T3's store is working memory: the
  board of requests, the results of runs, temporary hints for a task.

## Who decides what

| Decision | Who |
|---|---|
| What the milestone is; what the roadmap says | the program's architect |
| The criteria, which repositories change, what each reaches, where the seams are | the epic's architect |
| The criteria of a milestone in a root that is the only repository | the program's architect, in the milestone's task |
| Shared rules, the map and glossary | the epic's architect, in the root's `engineering/system/` |
| What changes for readers | the architect in each task, or the coder for a standalone loop |
| [Published instructions](review-loop/README.md#published-text) | the writer edits its pages, the coder handles other paths and commits the whole change, the reviewer checks the reader's path |
| The root's own code (the stack scripts, a shared check) | the root's loop |
| The shape of an interface | the repository that serves it |
| How a repository builds its part | its loop: its coder and reviewer |
| Whether a neighbour's request is built or refused | the repository asked |
| What the feature must keep doing | the acceptance tests of the repository that owns it |
| Whether a milestone has something to show on its stand | the program's architect (`qa`) |
| Whether a declared goal is complete | an independent final review of its coverage and evidence |
| Whether an end-to-end test is written or run at all | the owner, by asking for it |
| Which end-to-end tests a milestone writes and runs | the program's architect (`e2e`), within the owner's request |
| Whether what a user gets on the running system is what the milestone's task asks | the program's QA, through the user's door |
| What the product should do; merging into the default branch; what a [question](#questions-to-the-owner) asks | the owner |

## Start and follow a run

The skills `epic` (for `program` too) and `review-loop` start a run from a chat. Codex links to the same
skills as Claude, including on hosts that skip Claude settings. To start by hand, use the input from
the workflow's README. Generate and record a fresh key per request, including a manual continuation.

```sh
key=$(node -p 'crypto.randomUUID()') && echo "$key"
```

If a reply is lost, resend only the start command with the saved key and identical input.
T3 returns the same run for that workflow and key, even across projects.

```sh
t3 workflow start epic --key "${key:?}" \
  --input "$(jq -n --arg root /abs/root --arg thread "$T3CODE_THREAD_ID" --rawfile task task.md '{$root, $thread, $task}')"
```

The run, those it starts and their questions are on the Workflows page of T3. `t3 workflow show <run>` prints its
steps, `t3 workflow list` the runs. To read further, pass `--before <last run id>` with the same filters. The
workflows follow these pages themselves, narrowing the search by workflow, key prefix, tag or status. For a known
run, `t3 workflow show <run> --json` includes `run.retired` and the steps. An agent step is an ordinary thread,
open to read and to steer. A run it started has a row of its own in "All runs", open at any time, while it runs and after: the filter `m64` finds a program's run
of the milestone 64 and all it started, `epic/<id>` an epic and its loops. The step that waits for it has under it
each title of that run (the round it is in) and why it is paused. A script that runs for minutes (the full CI, the
checks, the start, the end-to-end tests and the stop of a stand) has under its step what it prints, once a minute, as
`<step>/out-<n>` (`lib/live.mjs`). Open a step in T3 for its result, or read `steps[].result` in
`t3 workflow show <run> --json`. A `step.try` result carries `outcome` and either the indented `value` or the
failure `reason`. T3 keeps reports, including each milestone and cancellation, under `notifications/<thread>/<run>/<step>`.
Read them with `t3 workflow store list "notifications/$T3CODE_THREAD_ID/" --json`. Chat input can answer a pending question, so notices never start a chat turn.

### Commands on an issue

A comment on an issue of a connected repository starts and stops the runs there (`github-comment.mjs`). The command is
the whole comment:

| Comment | What it does |
|---|---|
| `/t3 program` | starts a `program` with the issue's title and body as its goal. The program itself sees whether the root is the only repository and takes loops or epics accordingly |
| `/t3 epic` | starts an `epic` on the issue, in a root whose `epic.json` names its repositories |
| `/t3 stop` | the program ends once its milestone is merged or dropped; a question of that milestone still waits for its answer. An epic or a review loop of its own starts nothing after it, so it only goes on to its end |
| `/t3 stop!`, `/t3 STOP`, with any number of `!` | cancels active runs and blocks retries of a pending start. A new comment can start fresh |
| `/t3 resume`, `/t3 continue` | goes on with what was started on the issue and stopped or failed |
| `/t3 resume {"autoMerge":false,"epic":{"reviews":4}}` | changes only the named settings when starting a replacement run. A live run keeps its input |

What a resume does depends on what it finds (`lib/commands-resume.mjs`):

| On the issue | Then |
|---|---|
| a run that a failed step holds (`paused`), or one that a run there waits for, such as a loop of its epic | the step runs again, as by `t3 workflow resume` |
| a program or an epic under way, with nothing failed | nothing starts; a `/t3 stop` that has not ended the program yet is taken back |
| a program that ended, was cancelled or is retired | a new run [goes on with the program](program/README.md#going-on-with-a-program) |
| an epic that ended or was cancelled without passing, or is retired | a new epic [goes on with its work](epic/README.md#going-on-after-an-epic) |
| an epic that passed; a review loop that ended | nothing: the reply says so |

- Commands on a sub-issue target the parent program or epic even after it ends. Start a replacement on
  the parent's own issue. On an owner-created issue the latest start or saved input identifies the attempt.
  A late final report belongs to its own run. Stops follow automatic handoffs. An immediate stop cancels
  active successors too. An explicit restart starts a new chain and records its ID before recovery.
  When timestamps tie, only a marker preceding the command establishes that the target existed.
- Starts reserve the issue across pauses. Retry a paused command with `t3 workflow resume <run>` using
  the id in the reply. Even if the command lost its reply or was cancelled, `/t3 resume` can wake a
  paused run identified by the workflow and exact comment key. The latest verified comment ID in
  `github-commands/<encoded issue URL>` prevents late commands from targeting a newer start.
- A resume records each wake separately. Before retrying, it compares the pause time, counter and failed
  step attempts. If they changed, inspect the run before sending another command.
- Only logins in [`OWNERS`](lib/connected.mjs) can issue commands or direct the program on GitHub.
  Commands must be original issue comments. GitHub supplies the author. Agents never see `/t3` comments.
  The workflow marks them with 👀 and answers unknown commands with the command list.
- A fresh `/t3 program` or `/t3 epic` uses the workflow defaults. Commands use the connected checkout and report on
  the issue. They carry no thread, watcher or worktree from another run.

### Settings on resume

Before planning, a program or a standalone epic records the owner's input in a comment on its issue.
The comment holds an encrypted copy for `/t3 resume`. The server uses `age` and the SSH identity named by
`FNOX_AGE_KEY_FILE` in its fnox profile. A new T3 needs the same identity and GitHub account. The issue,
workflow, program or epic id and explicit run id must match the marker and encrypted input. Only
the workflow account's unedited comment counts.
If the record is missing or unreadable, the command starts nothing. Check the command run in T3 and
the server's identity, or start from T3 with the intended input.

A key or GitHub failure pauses at `gh-input`. An encrypted record too large for one comment stops the
run. The workflow checks UTF-8 size before encryption and checks the complete Base64 body before posting.
A GitHub command refuses an obviously oversized request before starting a replacement. For a program,
commit the goal in the root and give its path as `goal` (for example `PRD.md`). For an epic, shorten
`task` or link a description the agents can read. Start from T3 with the revised input. A program's
automatic issue uses the headline as its public title and leaves the full goal out of the body.

A replacement run takes the original goal or task, base, approval and publishing choices, full limits and
explicit model selections. Roles left out take the current workflow defaults. A program's automatic next
milestone keeps counting down without replacing the saved limit. The program recovers its position from
its milestones. An epic adds a fresh account of work begun to its original task.

To change settings for a replacement run, append a JSON object to `/t3 resume`. For example,
`/t3 resume {"push":false,"approvePlan":true}` keeps a standalone epic's changes local and asks for its
plan. For a program, name epic settings under `epic`. Each named model or list replaces the whole selection.
A command comment is public. Keep credentials out of tasks, goals and commands. For private changes start
from T3 with the full input. The workflow still publishes plans, questions and reports on the issue.

To connect a repository, add its registered root checkout to `ROOTS` in `lib/connected.mjs`, apply the dotfiles and run

```sh
node ~/.t3/workflows/lib/connect-hooks.mjs
```

The script makes this T3 server the one that answers: it calls the hook's public address to see that it gets here, then
makes the webhook of every connected repository or puts the address in place of an older one. The address holds a secret
and is gone with T3's data or its link to [T3 Connect](../README.md#manual-steps-once-per-machine), so the daemon of T3
runs the script at each start. Where commands do nothing any more, run it by hand: it says what is missing. Of two
servers, the one that ran it last answers.

A webhook takes an admin of the repository. `kvokka-agent` is one in `umum-ai`; in a repository of a user only the owner
is: they run it with a token of their own ([admin:repo_hook](https://github.com/settings/tokens/new?scopes=admin:repo_hook)),
`GH_TOKEN=<token> node ~/.t3/workflows/lib/connect-hooks.mjs`.

A command sent while the server is off is lost, unless Settings → Sharing & access → "Hold webhooks while offline" is
on: T3 Connect then keeps it for a day. "Redeliver" in the webhook's Recent Deliveries on GitHub sends a lost one again:
a comment is carried out once, however often it comes.

### Questions to the owner

A question appears under "Needs you" and a notice on the run's issue, if any. An epic's clarification
links to the private question in T3. T3 saves the notice under `watcher`, defaulting to `thread`.
Check open questions in T3 before answering. A saved notice can outlive the question. A comment on the issue answers nothing.

Every question is laid out by `questions` of `lib/github.mjs`, for an owner who has followed nothing: what is to be
decided, why they are asked, what speaks for and against each choice, and folded under it what they may look up (the
plan, a summary, the folders). T3 lists it by what they are to do (`ASKS` there): an agent asks, a plan to approve, work
to accept, a run that is stuck.

```sh
t3 workflow questions                                        # every open question: the run, its name, its text
t3 workflow signal --run <run> --wait <name> '{"choice":"<choice>","reason":"<text>"}'
t3 workflow withdraw --run <run> --wait <name>               # close it unanswered: the run goes on as below
```

A question has no deadline: a run waits for its answer, and so does the run that waits for that one. Withdrawn:

| Question | Its name | Withdrawn unanswered |
|---|---|---|
| of a loop's coder that is blocked | `owner-coder-<round>` | the next coder decides and says what it chose |
| of the architect (an epic, a program) | `owner-<k>`, `owner-milestone-<k>` | the architect decides and says what it chose |
| the architect refuses a blocking finding of the last review of its plan, or `approvePlan` | `owner-<k>`, `owner-plan-<k>` | the plan stands approved |
| loops of an epic did not pass | `owner-<k>` | the epic goes on with them as they are |
| a missing stand prerequisite or a milestone to merge | `owner-merge-<n>`, then `owner-merge-<n>-again<round>` | the program ends, the milestone not merged |
| a session gave no result, including a brief too large to start | `<step>/stuck-<k>` | the run stops |

For a stuck session or a missing agent report, the issue and saved notice show the failure class, the action and a link to the run on the local
T3 server. The provider error, last messages and worktree details stay in T3. Keep them private.
T3 corrects a rejected submission in its own thread. If it still needs help, `again` asks that thread
for the result alone. After other failures the workflow checks that the thread stopped, including when you
choose `stop` or withdraw. If that check pauses, inspect `t3 thread show <thread>` and resume the failed step
once the thread is idle.

### What you see, and what to do

| What you see | What it is | What to do |
|---|---|---|
| `paused` | a step of the run failed, the start of another run (`<step>/start`) among them; T3 tells no one. The failed step and its error are in `t3 workflow show <run>` | Fix the cause. T3 runs the step again by itself after 5, 20 and 80 minutes, then no more; `/t3 resume` on its [issue](#commands-on-an-issue) or `t3 workflow resume <run>` runs it at once. Never cancel it to make it go on: a cancelled run is never resumed |
| `"retired": true` in `t3 workflow list --json`, or "Version … is not registered" from `resume` | the server [restarted without its version](#changing-the-workflows); the run never goes on | A program, also when it is its milestone's build: start it with [`"program": "<id>"`](program/README.md#going-on-with-a-program). A loop of your own: cancel it, then [`continue`](review-loop/README.md#continue). An epic of your own: [go on from it](epic/README.md#going-on-after-an-epic) |
| "Run is stuck" | a session needs a decision | Read the diagnostics in T3. Verify the previous session has ended and repair the cause before choosing `again`. If T3 still refuses the [message size](#limits), choose `stop` and inspect the rejected message before restarting |
| a question | the run waits for it, without a limit | Answer it, or withdraw it to leave it to the run |
| "⛔ Not checked" in a milestone's report | its build passed, its stand could not be looked at | Read in the same line what became of its work. Merged: the next milestone repairs it and has it checked, and only what no agent can give (an access, a budget, a tool of the host), which the report names, is yours. Dropped, on your word: it is not in the program, and its work stays on the branch named |
| "❌ Not done" in a milestone's report | its stand showed the task not done, or its build did not pass and you were asked | The same: merged, the next milestone repairs it; dropped, its work is left on its branch |
| a stand script exited 75 after a successful build | `stack-build`, `stack-up` or `stack-e2e` needs access, budget or a host tool | Follow the instructions in the question, then choose `again` for the same commits or `stop` to keep the work unmerged |
| the question of a milestone whose stand did not hold it | the second in a row, so the agents could not repair it | Repair the cause, on the machine or in commits on the milestone's branch, and answer `again`; or merge, drop, stop |
| the question of a milestone whose build did not pass | its loops did not pass, or it could not begin; `again` is not offered, since its stand was not reached | Answer one of the choices it names: merge (only where the build left a commit), drop, stop |
| a loop reached its CI or review limit | it did not pass | [`continue`](review-loop/README.md#continue) it with fresh limits |
| an epic stopped and named a missing base or a folder outside a repository's worktree list | it could not prepare that repository with the supplied input | Give the new epic a base that resolves to a commit in each repository and a registered worktree for each folder you supply |
| an epic ended `failed` or `stopped`, or was cancelled | loops did not pass, a request is left without an answer, or the reason it names | [Go on from it](epic/README.md#going-on-after-an-epic) |
| a program ended before its goal, or was cancelled | the limit of `milestones`, a stop, a build that left no result, of which no merge is asked | Start it with [`"program": "<id>"`](program/README.md#going-on-with-a-program) |

A cancelled run (`t3 workflow cancel <run> --reason "<why>"`) ends the runs it started and tells what becomes of its
work: each README says where. Cancel the run that started the others, not one of those it waits for:
a build cancelled alone ends its program.

## GitHub

`program` and `epic` take `issue`, the URL of an issue in the root repository (`gh` reads no `<owner>/<repo>#<n>`),
and show their work there: [an epic's](epic/README.md#github), [a program's](program/README.md#github). `review-loop`
posts its start on its issue before standalone work. Child loops keep their parent's route. The root and its repositories belong to one owner: a sub-issue cannot
hang under an issue of another owner. GitHub offers types and statuses of issues to the repositories of an
organization; where it has none, the step that sets them fails in the journal and holds nothing back.

A session that commits (a loop's coder, a seam's side, an architect) puts in the body of each message what the commit
did and why, and ends it with the trailers `Refs: <the run's issue>` (when it has one; a milestone's issue is a
sub-issue of its program's) and `T3-Run: <workflow> <run id>` (`commitsOf` of `lib/brief.mjs`).

GitHub is reached through `gh`, run in each repository's own checkout, which is how a call finds its repository
(`lib/github.mjs`). A step may run twice and makes nothing twice: what a run made carries a hidden marker
(`<!-- t3 epic <run> <repository> -->`), and a step looks for it, for the branch's open pull request or for the
relation before it writes. The workflow reads every page of comments and checks that its own account wrote
the issue or comment carrying a marker. An unreadable `issue` ends an epic and pauses a program. A sub-issue that cannot be made
pauses them, and so does an epic's plan that cannot be posted; a program's comment on its plan that fails stands in the
journal alone, and the milestone is built. The issue of a milestone that cannot be closed pauses the program: it is the
record that the milestone is settled. A merged milestone also waits for its accepted commits on every
participating origin. The program checks the commits again on recovery. A failed draft preview stays in the journal.
For a passed standalone epic or a completed program, delivery to GitHub must succeed for every changed
repository before the issue can enter review. A paused step retries the missing delivery. The workflow
checks the source repository, branch, commit and default target of every PR before marking any ready.
It checks again before each transition and verifies the full set afterwards. GitHub can accept only part
of a batch. Resume retries the remaining work. Cancellation reports the observed states and heads
and leaves the PRs as they stand. Workflow pushes send only the requested branch, even with `push.followTags` enabled.

## Where things are

For server data below, replace `~/.t3` with `$T3CODE_HOME` when set. Use that same home for usage and relay diagnostics.

| What | Where |
|---|---|
| An epic's work | the branch `epic/<id>` of the root and each scouted repository (with `base`, of every repository), in `~/.t3/worktrees/<repository>/epic-<id>`, or in the program's worktrees for a milestone. The `config` step records each starting commit |
| A program's work | the branch `program/<id>` of the root and of every repository, each with a worktree, `~/.t3/worktrees/<repository>/program-<id>`; a milestone that a review loop builds, `milestone/<program id>-m<n>[-<attempt>]` there |
| The work of a review loop of its own | [where it was started](review-loop/README.md#where-it-works) |
| The result of an epic, of a loop | T3's store, `run-results/<run id>` |
| A child awaiting cleanup | T3's store, `children/<workflow>/<key>` with the parent and child run ids |
| A program's history location | T3's store, `program/<id>/issue` with the issue URL, a pending lookup or local mode |
| Commits before planning and a published milestone awaiting closure | T3's store, `program/<id>/planning` and `program/<id>/closing` |
| An epic's board and private planning answers | T3's store, `epic/<id>/board` and `epic/<full run id>/answers` |
| A milestone merged or dropped: what the next one is told of it, and whether its stand alone failed it | the milestone's issue, closed, and the comment that closed it (`lib/program-told.mjs`); of a program that is not on GitHub, T3's store, `program/<id>/m<n>` |
| For a program's cancel: each stand until its `stack-down` exits 0 | T3's store, `stands/<run id>/<EPIC_ID>` |
| A stop for the current chain of program runs | T3's store, `program-stops/<first run id in chain>` |
| A pending GitHub command and an immediate stop for its exact key | T3’s store, `github-starts/<encoded issue URL>` and `github-stops/<command run id>` |
| An edited comment the architect acknowledged | T3's store, `comment-edits/<node id>` |
| PRs being marked ready and the changes the run confirmed | T3's store, `pulls/<run id>` |
| [Temporary hints](review-loop/README.md#temporary-hints) and what a `continue` takes over | T3's store, `review-loop/hints/<project hash>` and `review-loop/runs/<run id>` |
| A loop’s CI and check logs | `~/.t3/workflow-files/<run>/ci/` |
| Final CI for an epic or program | `~/.t3/workflow-files/<run>/ci/<repository>/` |
| [Before and after](review-loop/README.md#before-and-after) | `~/.t3/workflow-files/<run>/comparison/<round>/` |
| A [large session brief](#limits) or a loop’s shared rules | `~/.t3/workflow-files/<run>/scratch/brief-<random>/input.md` on the server. The `brief-<step>` or `brief-rules` step records the path |
| What a stand's scripts printed | `~/.t3/workflow-files/<run>/stand-<EPIC_ID>/<stand>/<script>.out` and `.log`, on the server only |
| QA's evidence of a milestone | `~/.t3/workflow-files/<run>/epic-<EPIC_ID>/<stand>[-recapture-<random>]/`, and on GitHub the root's branch `qa/<program id>/m<n>[.<attempt>]-<k>` |

`<id>` is the first eight characters of the run's id, a program's of its first run; `t3 workflow store list <prefix>`
shows the store. The keys of the runs a run starts:

| Run | Key |
|---|---|
| an epic's loop | `<epic run id>/<wave>/<repository>`, the waves `build`, `build-more-<n>`, `build-requests-<k>`, `build-answers-<k>` |
| the build of a milestone | `<id>/m<n>`; planned again `<id>/m<n>.<attempt>`; sent back by its stand `<id>/m<n>[.<attempt>]/qa<k>` |
| the loop of its end-to-end tests, of its stand's start | `<program run id>/e2e-write-<n>`, `e2e-fix-<n>-<k>`; `stand-fix-<n>-<k>` |
| a run started by a comment | `github/<the comment's node id>` |
| the program's next run | `<id>/m<n+1>/<first run id in chain>`. Every run of `program` carries the tag `program-<id>` (`t3 workflow list --tag program-<id>`) |

A new worktree runs `runOnWorktreeCreate` from the selected commit, checking its local `t3.json` each time.
A pending `t3-switch` in the private Git directory requires a successful switch on retry. Failed setup scripts run again. Replay waits for Git and requires the creator mark after checkout.
If missing, check `post-checkout`, save work, then unlock and remove only that worktree before retrying.
For a moved checkout, restore its directory or use `git worktree repair <new-path>` in the main checkout.
A passed epic removes its own clean worktrees on the expected branch and commit after publication.
Supplied directories and all branches stay.

## Limits

[Parallel work](lib/parallel.mjs) uses separate limits. T3 admits four loop sessions and two loop CI
steps across the server. Owner questions and child waits hold neither slot. CI, fixers and requested checks
also hold a file lock in `$T3CODE_HOME/workflow-files/project-ci` (default home `~/.t3`) until the command
exits. This includes parallel final checks and commands still finishing after T3 releases a cancelled slot.

Supply positive integers for `milestones`, `ciCycles` and `reviews`. A program takes the loop limits
under `epic`. The workflows check them before planning. `/t3 resume` checks the restored settings
with your changes before starting another run.

[Every agent call](lib/brief.mjs) checks the full message against T3’s 120,000-character limit after
including context, owner replies and retry diagnostics. A [review loop](review-loop/README.md#a-round)
first shortens log output and can link its shared rules. If the message still exceeds the limit,
the session gets a path to the full original brief with instructions to read it before acting.
The files are private and read-only. They survive a pause and are removed by `onEnd` with any remaining
QA publication copies. Original QA evidence, stand logs and CI logs stay outside the scratch directory.
The server keeps these files after the run ends. A continuation can still refer to them.

T3 can retry a cut-short turn after interrupting it. `lib/persist.mjs` makes one additional automatic
attempt with diagnostic context only for a cut-short turn with a successful interrupt whose thread
reports `failed` and no active run. Manual stops, timeouts, uncertain stops, unknown states, start
failures and missing results all go to the owner. A second failure also goes to the owner.

| What runs | At most | Then |
|---|---|---|
| a coder | 2 hours | T3 requests a stop and the owner is asked before another session starts |
| a reviewer of a loop; an architect; a session of a seam | 1 hour | the same |
| a scout | 30 minutes | the architect is told that its digest is missing |
| a review of a plan | 30 minutes | [session recovery](#questions-to-the-owner) if the round has no valid result, otherwise the plan names any missing reviewers |
| a review of a seam | 30 minutes | the run goes on without it and says so |
| a review of goal completion | 30 minutes | the program stops and leaves its pull requests in draft |
| QA | 1 hour per session | the milestone counts as not checked. A failed [recapture](program/README.md#what-is-looked-at-on-the-stand) blocks automatic merge |
| a summary | 20 minutes | the loop goes on without the summary |
| the silence between its turns of a coder, a reviewer, an architect, a scout, a session of a seam, QA | 30 minutes in a loop, 10 in an epic and a program | it is asked for its result |
| the full CI | [the project's budget](review-loop/README.md#the-budgets-of-time) | it is red |
| a run a coder asked for in `checks` | 1 hour, 3 per session | it is stopped and shown as it is; one too many is not made |
| a script of the stand, a `runOnWorktreeCreate` script | 1 hour each | its process group is stopped. Worktree setup stays pending. A stand whose start or end-to-end tests ran out of time counts as not checked |

| What is counted | At most | Then |
|---|---|---|
| rounds of planning of an epic | 6: the first, and one for each answer of the owner, each review that sends the plan back and each plan that cannot be run (a repository or a topic it names does not exist). A newly scouted group adds a planning turn | the epic ends without a plan |
| rounds of planning of a milestone | 3 including replies to the owner and corrections after a failed goal check, 5 where the milestone's task is reviewed, plus a turn for each extra batch of comments waiting at the start | the program ends |
| reviews of a plan | 2 | it is built, or the owner is asked when the architect refuses a blocking finding |
| full CI cycles of a loop | `ciCycles`, default 15 | a green result can still reach review, another required cycle [ends the run](review-loop/README.md#the-end) |
| independent reviews of a loop | `reviews`, default 3 | the final review must pass |
| times an epic settles its board of requests | 3 | a missing or unseen answer fails the epic |
| builds of a milestone again after its stand | 2 | it [fell on its stand](program/README.md#the-owner-and-the-program) |
| milestones | `milestones` from a run on, default 10; on GitHub also the 100 sub-issues one issue takes, those already under the program's issue included, whoever made them (a milestone planned again keeps its own) | the program ends: [`"program": "<id>"`](program/README.md#going-on-with-a-program) goes on after the first limit, a new program with `base` on `program/<id>` after the second |

- A round of planning is one turn of the architect's thread. Retrying a failed session uses the same round.
- A branch that adds a file under `.github/workflows/` needs a token with the `workflow` scope to be pushed.
- [Stand diagnostics](lib/stand-diagnostics.md) reports independent evidence about remaining resources without changing them.
- A pull request goes into the repository's default branch, also when the run started from another `base`, and the
  branch is pushed to the remote `origin`.
- The agents run with their project's runtime mode: one that waits for approvals makes a session wait for the owner.

## Changing the workflows

Read “T3 Code” in the dotfiles `AGENTS.md`. Each run reads the Markdown prompts in its workflow folder at startup.

Look first for a feature of T3 or the harness. Use deterministic code where it is reliable and cheap to maintain.
Call an agent for judgement or when automation would be too expensive to build or maintain.
Before adding a call, check whether an existing step, a function or a field in the structured result of a session
already doing the work will do. Keep bookkeeping, routing, counting, deduplication, expiry and metrics in code.

Keep [navigation](../../../tools/t3-context.py) and its [index](../../../tools/t3_context_index.py) in sync with paths, module syntax and review evidence.
CI checks the checkout with Node and ast-grep, then exercises the CLI in disposable projects. Workflow tests use Node, Git, jq, `flock`, `timeout` and `tail` with GNU coreutils or uutils.

```sh
python3 tools/t3-context.py --check && python3 tests/test_t3_context.py
node --test homedir/dot_t3/workflows/lib/*.test.mjs
```

CI repeats the whole suite with `T3_TEST_EFFECT` pointing to a temporary installation of Effect.
See [t3-workflows.yaml](../../../.github/workflows/t3-workflows.yaml) for the commands.
Real codecs check agent replies, child inputs, step results and store reads and writes across pauses.
Both modes simulate T3 and GitHub. The replay helper checks step names within each pass and reuses
saved results across passes. Neither mode runs T3’s scheduler.

To exercise QA delivery with the managed Git hooks and secret scanner, run from the repository root

```sh
T3_TEST_HOOKS=1 PREK_HOME="$HOME/.cache/prek" node --test homedir/dot_t3/workflows/lib/program-qa.test.mjs
```

A step is made by `step` and `step.try` of `lib/step.mjs`, never by those of `T3`, or its result shows as one line of
JSON. Give a read `retry: READ_RETRY` for one more try on failure or exception. T3 runs the retries before
`step.try` returns a failure. Leave it off any step that can write, publish, start a run or cancel one. A run
paused at a failed step has its own [resume policy](#what-you-see-and-what-to-do).

Raise a workflow's `version` in [lib/versions.mjs](lib/versions.mjs) when its body changes, also by a change of `lib/` that renames, adds or reorders the
steps a helper makes (`persist`, `child`, `live`, a phase in `lib/<workflow>-*.mjs`): then that of every workflow that imports
it.

A change waits until no run is unfinished, since T3 reloads a file by itself as it is applied, one of `lib/` too.
Under the same `version` it reaches the unfinished runs at once. With a raised one T3 takes nothing of the file while
a run of the version before is unfinished. It tells no thread: the change held back stands in its log ("Some workflow
definition changes were not taken") and in T3's editor of workflow definitions. Until then it starts every new run, a
program's next one included, on that version, which reads the new prompts. A server that starts again (`pitchfork
restart t3`, or its `watch` when mise installs another T3) takes the new files whole and retires those runs: they
never go on, and a cancel runs no `onEnd` of theirs and reaches no run they started. A program's run need not be
waited for: the owner cancels it, and once the change is applied [goes on with the
program](program/README.md#going-on-with-a-program).

[Session defaults](lib/sessions.mjs) pin the workflow roles and reasoning effort. Check the provider catalog
when updating them. Runs use these defaults unless the input selects a model. The native `writer` and `helper`
roles live in the [coder profiles](../README.md#subagents).

The [prompt loader](lib/shell.mjs) expands [publication](lib/publication.md), [submission](lib/submission.md),
[questions](lib/question.md), [task size](lib/task-size.md) and [review](lib/review.md) rules only in prompts that request them.
Reviewers inspect code, tests, diffs and results. They leave worktrees unchanged and never run or commission checks.
The coder, workflow and QA keep their verification duties. Loop sessions share the [hint policy](lib/hints.md)
and [observation fields](lib/observations.md). Planners and plan reviewers share the [spending policy](lib/spending.md).

Run the [scheduler trial](trial/README.md) with temporary homes, loopback, synthetic projects and fake services.
