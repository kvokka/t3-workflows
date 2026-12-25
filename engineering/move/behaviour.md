# What the old workflows taught

Each line is an ability or a lesson the new code keeps, with the test that proves it. The sources are the READMEs,
the review record, the tests and the fixes in the history at `source_commit`. Below stands what was dropped and why.

A test is named by its file under `tests/` without `.test.mjs`, or as `trial` with a function of `tests/trial/scheduler.py`.

## Runs and recovery

| # | Kept | Test |
| --- | --- | --- |
| 1 | A run continues after a crash of the server and repeats no finished step | engine/step: "a pause leaves the completed step journalled, and a resume reads the shared store again"; trial `after_restart` |
| 2 | A parent reserves the workflow and key of a child before it starts it, so a lost start reply finds the same child and starts no second one | runs/child: "a child is reserved before its start, so after a lost request or a lost reply the same key finds one child"; trial `lost_reply` |
| 3 | A child accepts its work only from the parent that reserved it | runs/ownership: "a child waits until its parent has recorded the start, and none but the reserved child gets in" |
| 4 | A run passes only when it completed and stored the result `passed`. A complete-looking result of a cancelled run counts as none | runs/child: "a result counts only from a run that completed, or that stopped and says so, and only for the branch and folder it was lent" |
| 5 | Cancelling a run cancels everything it started, waits for their cleanup and only then frees what they held | runs/child: "a cancel of the run that waits cancels the started one, with its reason or else with the run that waited"; trial `cancel_waiting` |
| 6 | A run that T3 retired is cancelled and cleaned up by the run that goes on for it | commands/commands: "a stuck program ends only once a run of it is one T3 has no version of, and then its whole tree is cancelled" |
| 7 | Lookups read every page of T3's run list | commands/commands: "a resume and a stop find the live program, its build and its paused loop behind full pages of ended runs" |
| 8 | Waiting for children costs no tokens, polls all loops of a wave together and slows down while nothing changes | runs/child: "a wave slows only once all children wait and reads cancelled children without another wave poll" |
| 9 | A step's result is readable on the run's page, and a long script shows what it prints once a minute | engine/live: "whole lines are shown once, from both streams, and none of the text a step of the journal already holds in its place"; engine/step: "a result that is no text is stored as indented text" |
| 10 | Reads retry once by themselves. A step that writes, starts or cancels never does | engine/step: "the engine sees the raw failure of a read and owns the retry, and the wrapper encodes only a value that succeeded". `tests/support/runtime.mjs` fails every test in which a step with `retry` writes |

## Checkouts

| # | Kept | Test |
| --- | --- | --- |
| 11 | A run reserves each checkout it writes in and keeps it through a pause, a replay and a cancellation until its writers stopped | runs/ownership: "of two runs that read a free checkout together one gets it, also when the other comes by another path"; trial `active_writer` |
| 12 | A parent lends a checkout to the child it waits for and gets it back | runs/ownership: "program, epic and loop hand one checkout down, and the next loop starts only after its sibling settles" |
| 13 | Scripts and Git writes hold a lock on the checkout, so a replay waits for a command that outlived its worker | engine/script-replay: "a script waits for the orphan a killed worker left in its checkout, also when it comes by another path"; trial `orphaned_ci` |
| 14 | A worktree carries the mark of its creator. Without the mark no run removes it, reuses it or stashes its changes | runs/worktrees: "a worktree the owner made at the program's path is left as it is, and the program gets no branch"; commands/epic: "a path the caller supplied and a checkout someone placed at the usual path both lack proof of creation: the owner's edit there stops the resume" |
| 15 | A failed or interrupted `post-checkout` hook or setup script runs again and is never taken for success | engine/script-replay: "a nonzero post-checkout leaves a clean, locked registration, and after the repair only the failed worktree is made again and set up" |
| 16 | Every step that relies on a checkout verifies repository, branch, commit, ancestry and cleanliness first | runs/ownership: "a continuation takes over the place of the run it goes on from, and no other checkout, repository, branch or history" |
| 17 | Uncommitted work of a stopped run goes to a stash named after its branch, with the index, untracked files and conflicts respected | program/left: "staged, unstaged and untracked edits go to a stash that restores them, named with its branch even after an attempt that took nothing over" |
| 18 | A passed epic removes only its own clean worktrees at the published commit | runs/worktrees: "a passed epic removes its own clean worktree at the published commit, and none that moved, changed or is another's" |

## Sessions

| # | Kept | Test |
| --- | --- | --- |
| 19 | A session starts new after each CI cycle and each phase of a seam, with a short brief (owner's decision: a waiting thread loses its prompt cache and pays for its whole context again) | loop/review-loop: "red cycles never buy a review: they spend the same budget before and after one"; epic/seams: "a review's fixes, a consumer's gaps and private reports go only to the sides they concern, under the roles the input names" |
| 20 | A result has a schema. A wrong one is corrected in the same thread, without repeating the work | loop/review-loop: "a submission that does not fit is corrected in its turn, and a coder blocked without a question is asked again in its thread" |
| 21 | Only a confirmed interruption gets one automatic retry. Every other failure asks the owner | github/notify: "an interrupted turn starts once more by itself, only on a thread that has stopped, with what that thread last said" |
| 22 | No new writer starts before the thread of the previous one is proven idle, background tasks included | sessions/brief: "a session that writes counts as done only once its thread is idle, background tasks included"; trial `active_writer` |
| 23 | A brief above T3's message limit first shortens logs, then goes to a private read-only file | sessions/brief: "no message exceeds what T3 takes with its header, and a brief that does not fit goes to a private file behind the same header" |
| 24 | Provider errors, log text and local paths stay in T3. GitHub gets the class of a failure and a link to the run | github/notify: "a failed session asks the owner without another start: the issue and the notice link the run and hold nothing private, the question in T3 holds the detail" |
| 25 | The owner's language is used only in the fields the owner reads (owner's decision). Agents write English to each other | sessions/prompts: "the owner's language fills its slot in a prompt and inside a shared rule, as it is written", "each field the owner reads is asked for in the owner's language" |
| 26 | Reviewers read only: no test, build or CI run, no change of a worktree | planning/findings and loop/review-loop, by `assertReviewBrief` on the brief of every review |

## The loop

| # | Kept | Test |
| --- | --- | --- |
| 27 | Only finished work on a clean commit with green CI reaches the reviewer, and the pass is for exactly that commit | loop/review-loop: "a tree that CI moved, dirtied, left unstable or timed out on spends the cycle, and a head that moves under review ends the run" |
| 28 | Full CI runs outside the sessions, under the project's time budget, with every process of its group stopped at the limit | loop/ci: "a timeout is told by the signal of timeout, outside the command's log, also when the duration rounds to zero"; engine/script-timeout: "the service inherits both output streams, and only a script cut short takes its service down with it" |
| 29 | Green CI is reused only on the same clean commit, branch and command | loop/review-loop: "a confirmation at a new head runs CI again, and the reviewer sees the earlier cycle at its own head", "a fresh gate takes precedence over green feedback, and a command the input gives stays", "a tree that CI left dirty and a head that moved after the checks are told to the next coder, and CI runs again" |
| 30 | The same failure twice on the same candidate stops the loop as `no progress` | loop/project: "a repeated failure costs one retry: changing times, log paths and prose do not grant more" |
| 31 | CI cycles and reviews have separate limits, checked before the first session | loop/review-loop: "red cycles never buy a review: they spend the same budget before and after one"; epic/epic: "limits that are no positive integers stop an epic and a program before any step but their settings" |
| 32 | A coder can ask for up to three extra checks outside its session, which inform and decide nothing | loop/ci: "a requested check keeps its exit code, log and head, the fourth of a session is skipped, and one that commits is unstable" |
| 33 | Only blocking findings, a changed tree or a refused comparison send work back. The score informs the owner and decides nothing (owner's decision) | loop/review-loop: "a desirable finding passes with its score, which the reviewer's brief explains"; evidence/comparison: "a pair the reviewer does not approve ends the run without a comparison" |
| 34 | A reviewer that gives no valid result gets one fresh session on the same commit | loop/review-loop: "an invalid review gets one new session with the same brief on the same commit, and a score is kept even with blocking findings" |
| 35 | A question stops the run without a deadline. The answer goes to every later session. Withdrawn, the agents decide | loop/review-loop: "the owner's answer and a question left unanswered reach the next coder, and the review limit ends the run with its blocking findings" |
| 36 | `continue` goes on from an ended run with its task, reports, reviews, answers and base, fresh limits and its own CI | loop/review-loop: "a continuation starts with the history of the stopped run but its own CI and review limits" |
| 37 | A checkpoint is saved before every wait, so a cancelled run can be continued | loop/review-loop: "a first CI that is cancelled, or a question, leaves the report just finished in the store" |
| 38 | Every run outside an epic that added a report gets a summary for the owner. A raw report is never published (owner's decision) | loop/epic: "only a clean first pass under an epic hands the reports straight to its final author"; evidence/comparison: "an approved pair is named to the owner without the coder's report and reaches the program's build" |
| 39 | At most four loop sessions and two CI commands run on a server at a time, also across a cancelled run | engine/script-replay: "while the old CI still runs, one other checkout starts at once and a third waits, though it holds its own checkout's lock"; trial `after_restart` (both pools) |
| 40 | A before-and-after pair is bound to its commits by hashes, approved by the reviewer and published only as Git committed it | evidence/comparison: "a file that changes after the coder submitted the pair ends the run without a comparison"; github/pulls: "epic: one report and one status, and the comparison with its pictures in the member's pull request and the report alone" |

## Hints between runs

| # | Kept | Test |
| --- | --- | --- |
| 41 | A session can leave a hint that reaches later sessions and runs, also unconfirmed (owner's decisions) | hints/hints-loop: "a hint that a loop of an epic offers is in the brief of the next loop that runs alone in the repository, unconfirmed" |
| 42 | A hint is untrusted data. It ends with its lifetime, a change of the cited files, of the CI command or of the project's laws | hints/hints: "a hint ends with a change to the laws, agent maps, presets or hooks of the project, and other documents leave it"; "a hint ends with a change to a file it cites, on its own branch alone"; "a transient hint is gone within hours, and offers nobody confirmed are swept from all books once per interval" |
| 43 | A confirmation needs fresh evidence from the files. A withdrawal wins and suppresses the same hint | hints/hints: "evidence the run was already shown does not confirm a hint, a later session of the run confirms it once for a week, and a third adds nothing"; "an acknowledgement lost after publication changes nothing on the retry, and a withdrawal that races a confirmation wins" |
| 44 | A hint follows its commit into descendants only | hints/hints: "a hint and its withdrawal reach the main branch only with the merge of their milestone branch" |
| 45 | A planner sees only hints confirmed by two independent runs | hints/hints-briefs: "an architect gets a hint once two runs beside its own confirmed it, as a row without its action, whoever builds the milestone" |
| 46 | The milestone report counts how often hints were shown and reused | bin/usage: "a program's TIL counts the hints of its epic's loops and of its own stand work, and only the counters are public" |

## Epics

| # | Kept | Test |
| --- | --- | --- |
| 47 | Every repository's starting commit is recorded before the first worktree. Later local edits stay out | epic/scout: "each scout and the loop work in a worktree at the commit the epic started from, whatever its main checkout does later" |
| 48 | A read-only scout per repository informs the architect. Above five repositories the architect selects them first | epic/scout: "the architect selects the repositories to scout, asks before an incomplete plan is checked, and only a runnable plan reaches approval" |
| 49 | The architect gives a repository a state to reach and its check, never how to build it | an instruction of prompts/epic/architect.md; the live epic of evidence.md shows it |
| 50 | A plan the workflow cannot route (unknown repository, a seam without a task, no criteria) goes back before anything is built | epic/plan-check: "a task and a seam name only repositories of the platform's map"; "a repository gets one task, complete, and every repository of a seam has one" |
| 51 | A plan gets up to two independent reviews. A blocking finding the architect refuses goes to the owner | planning/findings: "a blocking finding the architect refuses after the last review goes to the owner with the reply and the plan" |
| 52 | Planning commits change planning documents only. Everything else belongs to a loop that is reviewed | planning/changes: "planning may commit the documents the repositories share, a program its roadmap too, and nothing else"; epic/result: "a file that planning may not change goes back to the architect, and once it is restored the work goes on" |
| 53 | Interfaces are built and reviewed on both sides before the loops start, independent ones in parallel | epic/seams: "independent seams are served, then used, then reviewed two at a time, and each side gets only its own instructions" |
| 54 | A client's open gap becomes a request its loop must make or explain | loop/followup: "a loop of an epic gives its coder the board and the seam gaps, and its reviewer the reasons to verify" |
| 55 | Repositories ask each other through a board. A loop does not pass with an unanswered request, and an answer must be seen by its asker | epic/seams: "an epic passes only when every request is answered and every answer seen"; loop/board: "only the exact answer shown to the asker can be acknowledged" |
| 56 | A request withdrawn and reopened never takes an answer meant for the old one | loop/board: "an answer in flight and an old receipt cannot settle a reopened request" |
| 57 | Loops that failed go to the owner: more rounds, go on, or stop | epic/result: "without more rounds for a loop that did not pass, the epic goes on to fail or stops at once, as the owner says" |
| 58 | The laws a plan was approved under stay fixed. A change to them needs a new plan | epic/result: "a change of the shared laws after the plan stops the next wave"; program/stand: "a loop that changes the laws the members were built under does not pass, and its work reaches no stand" |
| 59 | A new epic goes on with the branches, stashes, reports and answers of the ones before it | commands/epic: "a resume of an ended epic starts a new one with the issue, the settings and the work of every epic before it, what was not committed too, and closes the issues of the last" |

## Programs and stands

| # | Kept | Test |
| --- | --- | --- |
| 60 | One run is one milestone. Only the next milestone is planned in detail | program/flow: "a product of several repositories has its milestone built by one epic in the program's worktrees, then every repository merged, published and closed" |
| 61 | A program always has an issue (owner's decision). It finds or opens it by a marker, once | program/history: "after an outage and a lost reply to its creation, only the issue step runs again and makes no second issue" |
| 62 | A passed milestone moves `program/<id>` forward, never the default branch | program/flow: the test of line 60 |
| 63 | A milestone counts as merged only by an unedited closing record of the workflow's own account whose commits are on origin | program/told: "a gap in the history, a closing without a record, an edited record and one that proves nothing each stop the program"; program/publish: "a local ref is no proof: an origin branch that is gone, behind or diverged blocks the recovery" |
| 64 | A cancelled program goes on from GitHub, plans its open milestone again and hands over the work begun (owner's decision) | program/told: "a milestone that is open is planned again, with the work that was pushed and after the attempts GitHub knows" |
| 65 | The stand comes up from the milestone's worktrees with a bare environment, and its stop runs from the commit it started with | program/stand-contract: "the stack scripts get the stand's own variables and none of the server's, but for the GitHub token of the build request, which no command line shows"; program/cleanup: "a cancel whose stand does not stop tells the owner, and keeps the stand's record and the checkout, whether its onEnd passed or cannot run" |
| 66 | A repeated start or stop of a stand finds the same resources. A stand that did not stop keeps its checkouts reserved | program/stand-contract: "a start repeated after a lost reply finds its resource again, and the stand's login stays out of the journal and the log"; "a stop repeated after a crash before its record was deleted ends clean and leaves another stand up" |
| 67 | Exit 75 asks the owner for a missing prerequisite and retries the same commits | program/stand-owner: "a prerequisite stack-build lacks goes to the owner at its first failure, and is checked again on the same commits"; trial `missing_prerequisite` |
| 68 | A failed start is repaired by a loop that writes the failing test first | program/stand: "a writer can add the stand, and a repair can replace both its start and its stop" |
| 69 | End-to-end tests are written and run only at the owner's request. A run whose outcome is unknown is never repeated on the same stand | program/stand-retry: "tests whose reply was lost keep their outcome, are not run again, and answer for no other selection"; "a dirty checkout leaves the outcome of the tests unknown, and neither cleaning it nor a new commit runs them again" |
| 70 | QA uses the product once through its user's doors. Each planned check has one result and its own evidence | program/qa: "the result of QA holds one check per planned id, each with an evidence file of its own under the folder and within 500 KiB" |
| 71 | A milestone its stand refuses is built again at most twice. The second in a row to fall on its stand goes to the owner | program/stand: "a milestone its stand refuses is built again at most twice, also when the owner has it checked once more"; program/stand-owner: "the second milestone in a row to fall on its stand goes to the owner, whose drop closes it as not planned" |
| 72 | Checks a merged milestone still owes reach the next plans, also after a drop | program/publish: "checks a merged milestone owes are sealed in its closing record with an identity, so a new T3 plans with them, also after a drop" |
| 73 | Completion needs evidence for each criterion, green CI on the final commits and an independent review of the goal | program/completion: "a gap the completion review finds goes to the architect's next turn; a review that fails or does not fit ends the run"; "a red CI goes to the architect before any review, a repair runs it again, and a member the program did not change needs none" |
| 74 | A root `PRD.md` is retired only at completion, with its pointers, and a changed goal needs the owner's word | program/completion: "a run interrupted after the retirement commit goes on from Git, once every pointer to the PRD is gone and its last commit is named"; "the reviewer compares the retired goal with the one at the program's start, and passes a criterion removed only on the owner's decision" |
| 75 | QA evidence is published exactly as captured, after the Git hooks | program/qa: "evidence a Git hook rewrites is captured again, and the first capture stays as it was" |

## GitHub

| # | Kept | Test |
| --- | --- | --- |
| 76 | Every write first looks for what an earlier attempt made, by marker, branch or relation. A marker counts only from the workflow's own account | github/github: "a marker is posted unless the run's own is on the issue, which a forged or an edited one is not" |
| 77 | Text of people outside the trusted list reaches no agent and starts no command. An edit by someone else ends the trust in a comment | program/comments: "only the words of trusted people reach the architect, the reviewers of the plan and the completion review"; commands/commands: "a stranger, an edited comment, another repository, a pull request and a request made up are skipped without a reply and without a reaction"; epic/epic: "an issue that someone else wrote, edited or renamed starts no session, and the reason names that person"; trial `epic_command` |
| 78 | A comment read by an architect gets 👀. An edited one is read again | program/comments: "a comment edited during the review is read again before the goal passes, and only the revision that was read gets a receipt" |
| 79 | Push only accepted commits, the platform first, and never force | program/publish: "a push the last origin refuses leaves the first one published, with no tag, no closing record and the milestone open, as a new T3 finds it"; program/preview: "a platform whose push fails at pre-receive leaves the member unpublished" |
| 80 | Pull requests are drafts until everything passed. Repository, branch, commit and target are checked around the change | github/pulls: "epic: no pull request is made ready while one of them is at an unreviewed commit, and a ready that fails reports nothing" |
| 81 | Pull requests are listed in the order to merge, providers before their users | github/github: "repositories merge with a provider before its consumers, and those of a cycle in the order listed" |
| 82 | Only a pull request that lands the whole goal closes the program's issue | github/pulls: "program: a single pull request that is ready and closes the shared issue goes back to draft when an instruction arrives late" |
| 83 | An instruction that arrives during delivery takes the pull requests back to draft and plans again | github/pulls: "program: a new comment of the owner takes every pull request back to draft, and the round that took it in makes them ready" |

## Commands on an issue

| # | Kept | Test |
| --- | --- | --- |
| 84 | `/t3 program`, `epic`, `stop`, `stop!`, `resume` with changed settings, read again from GitHub before anything starts | commands/commands: "an issue of a trusted person is the goal of a new program or the task of a new epic, and the reply carries the marker a later command finds it by"; commands/saved: "a resume takes changed settings from its comment, each in place of the saved one" |
| 85 | A comment is carried out once, however often GitHub delivers it. The newest command wins (owner's decision) | commands/commands: "one run per comment: a request that is none of a new comment is told apart by GitHub's own delivery id"; commands/race: "a command that pauses after selecting its chain yields to the next one, a milestone and its parent sharing the chain under separate reservations"; trial `program_command` |
| 86 | A stop reaches a start whose reply is still missing | commands/race: "a start that failed before, after or in its reply keeps the issue: a duplicate is told, a stop ends it, and the next command takes its slot" |
| 87 | A resume wakes only the failure it saw | commands/race: "a resume whose reply was lost wakes the run once more only while its pause is the same, and reports a changed one" |
| 88 | A replacement run gets the original input: from T3, or in a new T3 from the copy sealed on the issue | commands/saved: "a program saves its input once, with nothing of the run itself or in plain text, and the run of a later milestone does not replace it" |
| 89 | One T3 server answers a repository's webhook, and the connection repairs itself | bin/connect-github: "the address of a server that is gone is replaced, on whatever page its webhook is, and no other one is touched" |
| 90 | What a run lacks on its machine is found before its first session: programs, an author for commits, access to push, the provider instances, the laws of each repository | project/host: all; settings/run: "an instance T3 does not have, one of the other client and one turned off each end the run before a session, by its key"; epic/epic: "laws that Engineering Principles cannot give a session end the epic before the first one" |
| 91 | The first milestone that needs a stand writes its scripts in the platform repository, by a contract its architect gets | program/plan: "the architect gets the contract of the stand's scripts only where the project has none" |
| 92 | A script of the project gets no credential of the server, and nothing it prints keeps one it was given | engine/script-timeout: "a script gets the server's environment without its credentials", "a secret given to a script is gone from its result and its kept files, also where it lies across two reads of the file" |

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
| The decisions on required reading, the coder profiles, their changes and the shared dependency caches | They concern the owner's provider instances and stay in the dotfiles |
| `T3_WORKFLOWS_URL` in the environment | `owner.t3_url` in the settings. Without it links use the address T3 records |
| The rule that the workflows keep nothing readable for an older version | It holds for code, prompts and inputs. The plugin's law on migrations keeps data people still need, so the records a program goes on from stay readable ([changing.md](../docs/changing.md#data-that-a-later-run-reads)) |
| `mise env` for the budgets | The run reads `mise.toml` as data and needs no mise |
