# What the old workflows taught

Each line is an ability or a lesson the new code keeps, with the test that proves it. The sources are the READMEs,
the review record, the tests and the fixes in the history at `source_commit`. Below stands what was dropped and why.

Tests are named by their file under `tests/`, or `trial` for a step of the scheduler trial.

## Runs and recovery

| # | Kept | Test |
| --- | --- | --- |
| 1 | A run continues after a crash of the server and repeats no finished step | |
| 2 | A parent reserves the workflow and key of a child before it starts it, so a lost start reply finds the same child and starts no second one | |
| 3 | A child accepts its work only from the parent that reserved it | |
| 4 | A run passes only when it completed and stored the result `passed`. A complete-looking result of a cancelled run counts as none | |
| 5 | Cancelling a run cancels everything it started, waits for their cleanup and only then frees what they held | |
| 6 | A run that T3 retired is cancelled and cleaned up by the run that goes on for it | |
| 7 | Lookups read every page of T3's run list | |
| 8 | Waiting for children costs no tokens, polls all loops of a wave together and slows down while nothing changes | |
| 9 | A step's result is readable on the run's page, and a long script shows what it prints once a minute | |
| 10 | Reads retry once by themselves. A step that writes, starts or cancels never does | |

## Checkouts

| # | Kept | Test |
| --- | --- | --- |
| 11 | A run reserves each checkout it writes in and keeps it through a pause, a replay and a cancellation until its writers stopped | |
| 12 | A parent lends a checkout to the child it waits for and gets it back | |
| 13 | Scripts and Git writes hold a lock on the checkout, so a replay waits for a command that outlived its worker | |
| 14 | A worktree carries the mark of its creator. Without the mark no run removes it, reuses it or stashes its changes | |
| 15 | A failed or interrupted `post-checkout` hook or setup script runs again and is never taken for success | |
| 16 | Every step that relies on a checkout verifies repository, branch, commit, ancestry and cleanliness first | |
| 17 | Uncommitted work of a stopped run goes to a stash named after its branch, with the index, untracked files and conflicts respected | |
| 18 | A passed epic removes only its own clean worktrees at the published commit | |

## Sessions

| # | Kept | Test |
| --- | --- | --- |
| 19 | A session starts new after each CI cycle and each phase of a seam, with a short brief (owner's decision: a waiting thread loses its prompt cache and pays for its whole context again) | |
| 20 | A result has a schema. A wrong one is corrected in the same thread, without repeating the work | |
| 21 | Only a confirmed interruption gets one automatic retry. Every other failure asks the owner | |
| 22 | No new writer starts before the thread of the previous one is proven idle, background tasks included | |
| 23 | A brief above T3's message limit first shortens logs, then goes to a private read-only file | |
| 24 | Provider errors, log text and local paths stay in T3. GitHub gets the class of a failure and a link to the run | |
| 25 | The owner's language is used only in the fields the owner reads (owner's decision). Agents write English to each other | |
| 26 | Reviewers read only: no test, build or CI run, no change of a worktree | |

## The loop

| # | Kept | Test |
| --- | --- | --- |
| 27 | Only finished work on a clean commit with green CI reaches the reviewer, and the pass is for exactly that commit | |
| 28 | Full CI runs outside the sessions, under the project's time budget, with every process of its group stopped at the limit | |
| 29 | Green CI is reused only on the same clean commit, branch and command | |
| 30 | The same failure twice on the same candidate stops the loop as `no progress` | |
| 31 | CI cycles and reviews have separate limits, checked before the first session | |
| 32 | A coder can ask for up to three extra checks outside its session, which inform and decide nothing | |
| 33 | Only blocking findings, a changed tree or a refused comparison send work back. The score informs the owner and decides nothing (owner's decision) | |
| 34 | A reviewer that gives no valid result gets one fresh session on the same commit | |
| 35 | A question stops the run without a deadline. The answer goes to every later session. Withdrawn, the agents decide | |
| 36 | `continue` goes on from an ended run with its task, reports, reviews, answers and base, fresh limits and its own CI | |
| 37 | A checkpoint is saved before every wait, so a cancelled run can be continued | |
| 38 | Every run outside an epic that added a report gets a summary for the owner. A raw report is never published (owner's decision) | |
| 39 | At most four loop sessions and two CI commands run on a server at a time, also across a cancelled run | |
| 40 | A before-and-after pair is bound to its commits by hashes, approved by the reviewer and published only as Git committed it | |

## Hints between runs

| # | Kept | Test |
| --- | --- | --- |
| 41 | A session can leave a hint that reaches later sessions and runs, also unconfirmed (owner's decisions) | |
| 42 | A hint is untrusted data. It ends with its lifetime, a change of the cited files, of the CI command or of the project's laws | |
| 43 | A confirmation needs fresh evidence from the files. A withdrawal wins and suppresses the same hint | |
| 44 | A hint follows its commit into descendants only | |
| 45 | A planner sees only hints confirmed by two independent runs | |
| 46 | The milestone report counts how often hints were shown and reused | |

## Epics

| # | Kept | Test |
| --- | --- | --- |
| 47 | Every repository's starting commit is recorded before the first worktree. Later local edits stay out | |
| 48 | A read-only scout per repository informs the architect. Above five repositories the architect selects them first | |
| 49 | The architect gives a repository a state to reach and its check, never how to build it | |
| 50 | A plan the workflow cannot route (unknown repository, a seam without a task, no criteria) goes back before anything is built | |
| 51 | A plan gets up to two independent reviews. A blocking finding the architect refuses goes to the owner | |
| 52 | Planning commits change planning documents only. Everything else belongs to a loop that is reviewed | |
| 53 | Interfaces are built and reviewed on both sides before the loops start, independent ones in parallel | |
| 54 | A client's open gap becomes a request its loop must make or explain | |
| 55 | Repositories ask each other through a board. A loop does not pass with an unanswered request, and an answer must be seen by its asker | |
| 56 | A request withdrawn and reopened never takes an answer meant for the old one | |
| 57 | Loops that failed go to the owner: more rounds, go on, or stop | |
| 58 | The laws a plan was approved under stay fixed. A change to them needs a new plan | |
| 59 | A new epic goes on with the branches, stashes, reports and answers of the ones before it | |

## Programs and stands

| # | Kept | Test |
| --- | --- | --- |
| 60 | One run is one milestone. Only the next milestone is planned in detail | |
| 61 | A program always has an issue (owner's decision). It finds or opens it by a marker, once | |
| 62 | A passed milestone moves `program/<id>` forward, never the default branch | |
| 63 | A milestone counts as merged only by an unedited closing record of the workflow's own account whose commits are on origin | |
| 64 | A cancelled program goes on from GitHub, plans its open milestone again and hands over the work begun (owner's decision) | |
| 65 | The stand comes up from the milestone's worktrees with a bare environment, and its stop runs from the commit it started with | |
| 66 | A repeated start or stop of a stand finds the same resources. A stand that did not stop keeps its checkouts reserved | |
| 67 | Exit 75 asks the owner for a missing prerequisite and retries the same commits | |
| 68 | A failed start is repaired by a loop that writes the failing test first | |
| 69 | End-to-end tests are written and run only at the owner's request. A run whose outcome is unknown is never repeated on the same stand | |
| 70 | QA uses the product once through its user's doors. Each planned check has one result and its own evidence | |
| 71 | A milestone its stand refuses is built again at most twice. The second in a row to fall on its stand goes to the owner | |
| 72 | Checks a merged milestone still owes reach the next plans, also after a drop | |
| 73 | Completion needs evidence for each criterion, green CI on the final commits and an independent review of the goal | |
| 74 | A root `PRD.md` is retired only at completion, with its pointers, and a changed goal needs the owner's word | |
| 75 | QA evidence is published exactly as captured, after the Git hooks | |

## GitHub

| # | Kept | Test |
| --- | --- | --- |
| 76 | Every write first looks for what an earlier attempt made, by marker, branch or relation. A marker counts only from the workflow's own account | |
| 77 | Text of people outside the trusted list reaches no agent and starts no command. An edit by someone else ends the trust in a comment | |
| 78 | A comment read by an architect gets 👀. An edited one is read again | |
| 79 | Push only accepted commits, the platform first, and never force | |
| 80 | Pull requests are drafts until everything passed. Repository, branch, commit and target are checked around the change | |
| 81 | Pull requests are listed in the order to merge, providers before their users | |
| 82 | Only a pull request that lands the whole goal closes the program's issue | |
| 83 | An instruction that arrives during delivery takes the pull requests back to draft and plans again | |

## Commands on an issue

| # | Kept | Test |
| --- | --- | --- |
| 84 | `/t3 program`, `epic`, `stop`, `stop!`, `resume` with changed settings, read again from GitHub before anything starts | |
| 85 | A comment is carried out once, however often GitHub delivers it. The newest command wins (owner's decision) | |
| 86 | A stop reaches a start whose reply is still missing | |
| 87 | A resume wakes only the failure it saw | |
| 88 | A replacement run gets the original input, sealed on the issue so that it survives a new T3 | |
| 89 | One T3 server answers a repository's webhook, and the connection repairs itself | |

## Dropped

| What | Why |
| --- | --- |
| `epic.json` with `about`, `coder`, `roadmap`, `sharedChecks` | `engineering/platform.toml` maps the repositories and `engineering/docs/platform/` describes them. Models come from the settings, the plan is `ROADMAP.md` |
| Shared checks run from a temporary checkout of the root (`EPIC_ROOT`, `shared`, rerun of unchanged members) | An older way of working. The laws ask consumers to depend on a released version of shared code and to pin the commit of foreign checks, so a member's gate changes only with its own commit |
| `engineering/system/` with rules, topics and overview copied into every brief, and the stamps that watched them | The plugin delivers platform laws to each session at the revision the workflow names |
| `ci-fix` and the commits the workflow made of its edits | Git hooks apply safe fixes when the coder commits |
| The checks of `project-bootstrap` (`--system`, `--worktree`, `--member`, `--t3`) | They served its handoff. `check-project` tells whether a run can start |
| The attribute `t3-rule` and the fixed list of rule files | Laws live in `engineering/laws/` and agent maps. Those end a hint |
| Comments of collaborators as "information only" | The law gives agents the text of trusted people alone |
| Page lists of the documentation writer in the coder's brief | A project's own instructions and guard say who edits a page |
| General rules on code, tests, compatibility, spending and documents in the prompts | Laws of the plugin. The loop keeps the few a round needs without it |
| The code navigation (`t3-context.py`) | It indexed one folder of 150 files. Modules by responsibility with checked directions replace it |
| The language file that chezmoi writes | `owner.language` in the settings |
| `mise env` for the budgets | The run reads `mise.toml` as data and needs no mise |
