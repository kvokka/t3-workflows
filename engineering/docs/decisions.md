---
type: Reference
title: Decisions
description: Look up what the owner decided about the workflows, why it holds, and what would reopen it, before you propose a change.
tags: [decisions, review, architecture]
---

# Decisions

Read the entries of your area before you change or review a workflow.

## Decisions by the owner

👑 marks the choice of the owner. Take it as given in a review. Propose neither its removal nor an alternative that the
entry rejects, and don't ask a question that its reason answers. The condition under **Reopen** or a word of the owner
reopens it. Where an entry has no condition, ask the owner. 🧩 marks a reason that an agent supplied.

Record a new decision here in the change that applies it.

### Settings and defaults

👑 The workflows run on their own defaults. One declarative settings file can change them, and nobody has to write it.

A new user needs T3 and nothing from another machine. With every choice of a person in one file, a tool can supply it
whole. Time limits, prompts, and schemas stay in the code.

- **Place:** [src/settings/file.mjs](../../src/settings/file.mjs), described in
  [Settings](../../docs/settings.md).

### Default instances

👑 The defaults use `claudeAgent` and `codex`, the provider instances that T3 brings along. The settings can replace them
with other instances.

🧩 Any other name would fail on a new T3 server. Profiles, with their context limits, sandboxes, and caches, belong to
the person who configures T3.

- **Place:** [src/settings/roles.mjs](../../src/settings/roles.mjs).

### Default models

👑 The defaults use the short names `opus` and `sonnet` for Claude.

T3 resolves these names to the current release through its model catalog. The catalog has no such names for Codex. The
defaults for Codex give an exact release and need an edit for a new one.

- **Place:** [src/settings/roles.mjs](../../src/settings/roles.mjs).

### Trusted people

👑 An agent sees the text of trusted people alone from GitHub, and they alone give `/t3` commands. The project's
`engineering/trusted-users.toml` on the default branch lists them. A project without that file uses the personal list of
the person who runs the workflows. Without either list, trust nobody.

This departs from the law that trusts nobody without a project list. The owner approved the exception. Keep the account
that the agents write with out of the lists. 🧩 Otherwise a text by one agent could command another.

- **Place:** [src/github/trust.mjs](../../src/github/trust.mjs).

### Commands on issues

👑 The `/t3` commands stay. The settings link each repository to one local checkout. A command reserves its
issue, also through a pause. Of all commands on an issue, the newest counts, even when an older one arrives later.

GitHub can deliver one comment twice, and a command must take effect once.

- **Place:** [github-comment.mjs](../../github-comment.mjs) and
  [src/commands/](../../src/commands/start.mjs), described in [Commands](../../docs/commands.md).
- **Reopen:** GitHub guarantees that it delivers a comment once.

### One home for each subject

👑 Engineering Principles contains the rules of development and the setup of projects. This repository contains what
belongs to the T3 workflows and leaves general rules out.

A copied rule and its original drift apart. Leave a rule that the plugin gives a session out of the prompts, and link to
the plugin where a reader needs it.

### Git hooks

👑 [hk](https://hk.jdx.dev) runs the Git hooks. This repository holds everything it needs and never depends on the dotfiles
of a machine. Its `mise.toml` names hk and every program that the hooks and tasks here call.

The hooks that every repository shares come from the
[global set](https://github.com/kvokka/dotfiles#git-hooks), since copies would drift apart. A machine can add that set. On
GitHub, the workflow of [gh-workflows](https://github.com/kvokka/gh-workflows#git-hooks) adds it from a pinned commit.
Without it, checks such as Gitleaks first run on the pull request.

- **Rejected:** prek with a `.pre-commit-config.yaml`.
- **Place:** [hk.pkl](../../hk.pkl) and [git-hooks.yml](../../.github/workflows/git-hooks.yml).

### Documentation check and law report

👑 The check of the documentation and the report on laws and owner decisions come from
[gh-workflows](https://github.com/kvokka/gh-workflows#laws-and-documentation), one shared copy for all projects. They look at
nothing outside the repository they run in, and they also run on your machine.

A copy in each project would drift apart from the others. 🧩 `mise run check` stays the one full command, so it checks the
documentation too. A pull request then gets this check in two jobs.

- **Rejected:** a check of the documentation written for this repository.
- **Place:** `docs` in [tasks.toml](../../tasks.toml), the commands in [mise.toml](../../mise.toml), and
  [laws-and-docs.yml](../../.github/workflows/laws-and-docs.yml).

### Known vulnerabilities

👑 The comment on a pull request lists the known vulnerabilities of the tools, actions, and packages. It informs and never
blocks.

The report comes from the same shared workflow. `report-vulnerabilities` prints it on your machine.

- **Rejected:** a task of `mise run check` that failed on an advisory.
- **Place:** [laws-and-docs.yml](../../.github/workflows/laws-and-docs.yml).

### Installation

👑 This repository installs what belongs to it, the skills included. The configuration of a machine clones it and calls
`install.sh`. The clone lies in the folder where T3 looks by default, `~/.t3/workflows`, and T3 loads the
workflows from it. No installation copies them, and no server needs `T3CODE_WORKFLOWS`.

A machine that copies parts by itself has to know their places, and breaks when they move. 🧩 The installation uses a
script and no mise task. For a task, mise first installs every tool of the development here, another T3 among them. A
person who runs the workflows needs none of them.

- **Place:** [install.sh](../../install.sh), described in [Install](../../docs/install.md#install).

### Default runtime for scripts

👑 All JavaScript and TypeScript of this repository uses Bun by default. Node.js goes: neither the tools in `mise.toml` nor a
script, a test, or a guide needs `node`, `npm`, or `npx`.

🧩 T3 forms the exception that nobody can change here. It loads the workflows in the Node it contains, whatever the machine has.
For this reason, the code that T3 loads leaves out the modules and globals of Bun.

🧩 The programs in `bin/` run in the projects of other people. A plain `bun` executes the `preload` of a `bunfig.toml`
it finds there and loads the `.env`, so a project could change its own review. The options in the first line of each program
prevent that. Start a program by its path and never with `bun <program>`. A [test](../../tests/bin/read-only.test.mjs) tries the hook for reviews in such a project.
Inside the T3 server, `process.execPath` gives the program of T3, which can't start a script.

- **Rejected:** the use of Node for the tests or for the programs in `bin/`.
- **Place:** [mise.toml](../../mise.toml), [tasks.toml](../../tasks.toml), and
  [src/engine/tools.mjs](../../src/engine/tools.mjs).

### Time for the checks

👑 `mise run check` of this repository may take 600 seconds. `mise.toml` sets this as `CI_BUDGET_SECONDS`.

🧩 The runners of GitHub differ in speed, and other work can take the processors of a development machine. Under the earlier limit of 300
seconds, the same commit passed or ran out of time. The [default of the workflows](../../docs/connect.md#change-the-time-limits) for other projects
stays at 300 seconds, and that for one test at 20.

### Language

👑 Texts that the owner reads as an agent wrote them use the owner's language. Everything else uses English.

Agents work best in English. An instruction to write another language spreads to everything a session passes on and
lowers the quality of the work. The settings give the language once for all roles.

- **Rejected:** a language per provider, profile, or role. Also a request to every agent to write the owner's language.
- **Place:** `owner.language` in the settings, the slot `{{ownerLanguage}}`,
  [question.md](../../prompts/shared/question.md), and
  [submission.md](../../prompts/shared/submission.md).

### Sessions

👑 A session doesn't wait through a long step such as full CI. The work continues in a new session with a short brief.

A session that waits longer than its provider keeps the prompt cache pays for its whole context again. Claude drops the
cache after five minutes. The price of a Codex coder doubles past 272,000 tokens of context. A new session costs less
than either and starts with a small context.

- **Rejected:** one thread that continues through CI or another long wait.
- **Reopen:** a provider keeps the cache through a full CI run and charges the same for a long context.

### New coder in each round

👑 A new coder session follows every CI cycle, for the reason under [Sessions](#sessions): the cache ends before full CI
does.

- **Rejected:** a return of the CI result to the same thread.
- **Place:** [review-loop.mjs](../../review-loop.mjs).
- **Reopen:** as for Sessions.

### Interfaces between repositories

👑 The role `seam` builds an interface between repositories. Each phase of that work gets a new session, for the reason
under [Sessions](#sessions). The role defaults to `opus` at high effort, and the settings or the input can replace it.

- **Rejected:** one thread per repository.
- **Place:** [src/epic/seams.mjs](../../src/epic/seams.mjs).
- **Reopen:** as for Sessions.

### Hints

👑 Temporary hints stay. They let one run warn the next, so that agents don't repeat a mistake run after run. The owner
needs them. Keep them also when the store turns out empty.

- **Place:** [src/hints/hints.mjs](../../src/hints/hints.mjs).
- **Reopen:** live runs show that sessions ignore the hints.

### Unconfirmed hints

👑 Other runs receive an offered hint before anyone confirms it, also after its own run ended. It lasts 48 hours, or 6
for a passing condition.

The next run must get the warning, and sessions of the same run seldom confirm one. A session treats a hint as untrusted
data and checks it before use.

- **Rejected:** removal of unconfirmed offers at the end of a run. Also a rule that hides a hint from other runs until
  someone confirms it.
- **Reopen:** live runs show that unconfirmed hints mislead sessions.

### Lifetime of a hint

👑 A confirmation in the hint's own run gives it seven days, the same as one in another run, for the reason under
[Unconfirmed hints](#unconfirmed-hints).

- **Rejected:** 48 hours from the offer despite the confirmation.
- **Reopen:** as for Unconfirmed hints.

### Scope of a hint

👑 A hint applies to descendants of its commit. A squash or a rebase ends it. Pull requests end in merge commits, which
keep the ancestry.

- **Rejected:** hashes of the cited files alone, without the check of ancestry.
- **Reopen:** the owner merges pull requests by squash or rebase.

### Answers between repositories

👑 A loop that continues for a neighbour's answer runs its whole round, with CI and review, even at an unchanged commit.

The review alone checks that the coder took the answer into account.

- **Rejected:** a pass for such a loop without CI and review.
- **Place:** `reconcile` in [src/epic/loops.mjs](../../src/epic/loops.mjs).
- **Reopen:** another check of the answer exists.

### Summaries

👑 Outside an epic, every run that added a report gets a summary by a summarizer.

The summary goes into the notice for the owner and onto GitHub. A coder's raw report must appear in neither.

- **Rejected:** the short report of a standalone run in place of a summary.
- **Place:** [src/loop/end.mjs](../../src/loop/end.mjs).

### Score of a review

👑 The score stays. The owner reads it to see at a glance where the work stands. Blocking findings decide a pass, and the
score has no part in it.

- **Place:** [reviewer.md](../../prompts/review-loop/reviewer.md).

### Procedure of a round

👑 The brief of a loop contains the procedure of a round. A project's own documents contain its facts.

A loop also runs in a project that nobody prepared for it.

🧩 The procedure says what a coder does with an answer of the owner. It also says that a choice reserved for the owner
remains undone until they approve it, even without the plugin. Engineering Principles says how to classify and record
the owner's words, and the briefs leave that out.

- **Place:** [coder.md](../../prompts/review-loop/coder.md) and
  [owner-words.md](../../prompts/shared/owner-words.md).

### Issue of a program

👑 A program always works with an issue: the one it gets or one it opens.

- **Rejected:** a mode without an issue.
- **Place:** [src/program/issue.mjs](../../src/program/issue.mjs).

### Continuation of a program

👑 A program that goes on after a cancellation plans the open milestone again, even when its build had passed.

T3 can't continue a cancelled run. Its roadmap includes that ability. Don't write a replacement for it here.

- **Place:** [src/program/resume.mjs](../../src/program/resume.mjs).
- **Reopen:** T3 can continue a cancelled run.

## Engineering findings

Agents checked these points. Reopen one with a new failing case, a changed goal, or evidence that disproves its reason.
Cite it and update the entry.

### Checkouts and publication

| Finding | Reason | Reopen when |
| --- | --- | --- |
| A pool of T3 can't replace the reservation of a checkout | The pool frees its slot when a run pauses. After the death of a worker, its command also needs the lock on the checkout, as [script-replay](../../tests/engine/script-replay.test.mjs) shows | The scheduler keeps both through cleanup |
| A registered worktree doesn't prove its checkout | A failed `post-checkout` hook leaves the same locked registration. Require the creator's mark. A switch can also fail after it moved `HEAD`, so check for an unfinished switch even [at the accepted commit](../../tests/program/publish.test.mjs) | Git gives lasting proof that the hook passed |
| Commands for the worktrees of a repository take a lock | Git 2.56.1 reads every registration for `worktree add`, `list`, `switch`, and `fetch`. Beside another change they ended with `failed to read …/commondir` or `Invalid path`. On 2026-12-25, four processes on nine ARM64 cores each made and removed 400 copies, four in parallel. Without the lock 112 of the 1,600 failed, and with it none. The [test](../../tests/git/snapshot.test.mjs) repeats this | Git locks the registrations itself |
| `git worktree remove` and `prune` can't clean up a copy | `remove` takes a path, where another worktree can lie by then. `prune` also forgets the worktrees on a disconnected drive. The clean-up deletes the [registration with its own mark](../../tests/git/snapshot.test.mjs) | Git removes a worktree by an ID that it never reuses |
| The clean-up follows records and never the content of a folder | A name with the suffix of the workflow once cost [somebody a worktree](../../tests/sessions/reading.test.mjs), and a search through all folders took the files of another workflow. An empty file, or one with the same text, can belong to somebody else too. For this reason the record has the inode number and the time of creation. A file system can give a freed number again, and the time tells the two apart | T3 gives a workflow a folder that nobody else can write to |
| The place in Git's registration shows that somebody moved a copy | With its drive away, the moved copy once looked like one that lost its folder, and the clean-up took [its index with it](../../tests/git/snapshot.test.mjs) | Git keeps who moved a worktree |
| Times tell who changed a checkout during a stop of a run, and a person decides where they leave doubt | A run once took [a commit from after its session](../../tests/sessions/left.test.mjs), since the branch had moved to an old commit and Git had packed the new one. A moved folder keeps the times of its files, and a deleted file has none. A person can also give a commit a false date from after the last one of the session. In a repository that Git has packed, or with reftable, nothing shows that. For background work, T3 gives the last word of the thread alone. A pin after such work moves it and can hide an earlier change. A change within four milliseconds of the end of a script can have the same time. The run doesn't notice when somebody deletes a new file before the first look after a session. From that look on, the store has the file | T3 runs a step at the end of a session before anything else can happen |
| The shell with the locks notes the end of a script, and without that end a person decides | The script's own shell once made the note. A script that somebody killed then had no end, and the next one [overwrote what a person had written since](../../tests/loop/ci.test.mjs). The outer shell also sees the end of a script that reached its limit. When the machine stops, it goes down as well | T3 keeps the end of a command that goes on without its server |
| A run sees the changes that `git status` can show | With `core.trustctime` off, or a submodule that Git should ignore, an edit once [looked like no change](../../tests/git/tree.test.mjs). For this reason, a run sets these for its own look. It keeps settings that describe the file system, such as `core.fileMode` and `core.ignoreCase`, and the mark `assume-unchanged`. Git never lists the files in the folder of a submodule that nobody has initialized | Git reports these files |
| A run keeps the state of a checkout in the store, beside the journal | T3 shows 8,000 characters of a result. A loop once went on [without the drafts of a cancelled one](../../tests/loop/cancelled.test.mjs), since they made a longer list. T3 can also lose the result of a look, and a second one then [missed a file that had gone](../../tests/loop/handover.test.mjs). An epic and a program once pushed [the commit of a person](../../tests/epic/result.test.mjs) that came after a cancelled loop | `t3 workflow show` gives a whole result |
| That state belongs to the branch that some work needs in a checkout, and each session and script of any run writes it | Each loop once kept its own. The next loop of an epic then missed [what the epic had seen](../../tests/runs/checkouts.test.mjs) after the one before. `/t3 resume` missed [a file of an interface](../../tests/commands/epic.test.mjs), which no loop had written. One record for the whole checkout lost the work of an epic to a later loop of the owner | A checkout has more than one writer |
| Each repository with a checkout at a path has a record of its own there | A person can put a checkout of another repository in that place and return the first one later. The record of the second one then hid [a draft that had gone](../../tests/runs/checkouts.test.mjs) from the first | Git gives a worktree an ID that a caller can require |
| A nested repository keeps the worktree of a passed epic unless its remotes have everything in it | Trials found work in a tag, in the log of a branch, in a linked worktree, and in a [repository without a checkout](../../tests/runs/worktrees.test.mjs). Each rule for one of them missed another. A copy of one tag stays too, though it has nothing of its own | Such copies fill the disk of an owner |
| The first five seconds after a script count as its own | A process that the CI of a project left behind can still write. A question after each CI would stop [such a project](../../tests/loop/ci.test.mjs) in every round | T3 ends each process that a script started |
| CI proves a commit where the attempt itself began in the clean checkout | An attempt can remove the file of one that a signal had stopped, and end in a clean checkout. After two lost results a loop gave [such a commit to a reviewer](../../tests/loop/stopped.test.mjs). The store has the decision from right after the script | T3 runs CI in a copy of the commit for each attempt |
| The setup of a new worktree doesn't watch ignored files | A script can need an ignored file, such as one with credentials. The person who adds it wants [the next attempt to go on](../../tests/runs/worktrees.test.mjs). A script that overwrites such a file does that at each run | A project can list the files that its setup may overwrite |
| A script begins once its run has looked at the checkout again | A comparison in the shell of the script read the warnings of Git as failures, needed programs that a machine can lack, and [missed the content of files](../../tests/loop/ci.test.mjs). After a stop, a shell that still waited started its script beside the next attempt | T3 starts a script after it has the lock and the place |
| Each look at a worktree with a proof waits for its lock | A script or a hook goes on after a sudden end of the server. Without the wait, the look saw [half of its work](../../tests/engine/script-replay.test.mjs) and the run reported a dirty worktree | T3 ends each process that such a server started |
| A recovery compares the creator and the repository right before each write | The state of the files says nothing of that. A clone with the same branch, commit, and files once lost its work [to a stash](../../tests/commands/replaced.test.mjs) | Git gives a worktree an ID that a caller can require |
| The last CI takes no word of a person for a change | It needs a clean checkout, so [the advice to accept a change](../../tests/loop/ci.test.mjs) led to the next refusal. The error once lacked the ID of the run as well. Each run then took the answer that a person gave another one. A program returned such an error to its architect, who could have [removed the change](../../tests/program/completion.test.mjs). An epic and a loop ended with one, and then nobody could [resume them](../../tests/epic/seams.test.mjs). Each of them now waits for whoever made the change | The last CI can run in a copy of the commit |
| A session needs the worktree as the run left it, before it starts | The first writer of an interface once committed [a file that somebody had left there](../../tests/epic/seams.test.mjs) while the epic planned. The check after the session came too late. A change during a session or a script counts as theirs, since nobody can tell the difference | Git tells who changed a file |
| Recovery takes over all uncommitted work in the worktree of a program, also of a person | After a cancellation or a `drop`, the work goes to a [stash named after its branch](../../tests/program/left.test.mjs), and the next build gets its name. The worktree belongs to the program, and an owner who repairs something there wants it kept. The choice `drop` names the stash. A comparison with the state from before the question once stood here. It asked about files of the project's own `stack-up`, and still missed some of a person. A missing file still needs the word of a person, since a stash can't have it | T3 keeps a person out of the worktree of a run |
| Commands of Git that delete work wait for a person | With a folder in the place of a tracked file, a stash deleted what Git ignores there, [also another repository with its commits](../../tests/program/left.test.mjs). A real merge of Git 2.56.1 wrote [over a file that Git ignores](../../tests/program/recovery.test.mjs) despite `--no-overwrite-ignore`. A switch emptied the folder of a submodule. The [test](../../tests/git/obstacles.test.mjs) shows for each case what Git does, and follows the advice of the error. An unfinished move of a file into a folder of the same name also waits. A person can stage it, and a stash then keeps it | Git refuses these itself |
| A copy shows whether a stash gives the same file back | A look at the attributes missed [a smudge filter and `eol=crlf`](../../tests/git/obstacles.test.mjs), which change a file on the way out alone. The copy goes through an index of its own. A trial on 2026-12-27 went through 1,020 states of one path with Git 2.56.1. It lost nothing, and each advice led on | Git tells before a stash what it can't bring back |
| Uncommitted work counts as committed with the same text alone | A commit of the text in the index [hid the loss of another one in the folder](../../tests/git/work.test.mjs), and so did a commit of the mode or of another edit. Whoever finishes a draft and commits that gets a question for it, and the error has the command that goes on. A trial on 2026-12-27 made 6,300 random sequences of edits and commits with Git 2.56.1. No text went without a question | Git keeps each text that a file had |
| Git decides whether the working copy of `t3.json` differs from the commit | A comparison of the texts refused a clean checkout with [other ends of lines, a keyword, or a link that Git writes as a file](../../tests/project/scripts.test.mjs). The check before a run compared less than the run and passed it | The run works in a copy of the commit |
| The CI command, the budgets, and the commands of a stand come from a commit | A look after the read doesn't show which text the step had read. Somebody once changed a budget and took that back before the look, and the run [kept their number](../../tests/loop/project.test.mjs) | A step can read a file and its state at once |
| Each child and each session that writes checks who made its worktree | The program checked its mark, and the epic it started switched the branch of [another worktree in that place](../../tests/runs/worktrees.test.mjs) in a later step. A pause can separate any two steps | Git gives a worktree an ID that a caller can require |
| A comparison goes out as the reviewer saw it, or stays on the server | The workflow once cut spaces at the ends of lines to pass Git hooks. For a change of such spaces the two sides then [became the same](../../tests/program/evidence.test.mjs) | Evidence has a home without the hooks of the server |
| Checks of a tree that look repeated stay | A pause can separate the steps `diff-<round>` and `preview-<round>`, and the preview alone needs a clean tree. `mergeOf` in [merge.mjs](../../src/program/merge.mjs) checks each tree before its switch, since hooks ran in the earlier ones. The check in `switchTo` of [worktrees.mjs](../../src/runs/worktrees.mjs) follows the move of `HEAD` | Git reports the state of the tree with the command that moves it |
| A milestone with uncommitted changes can't merge | The owner still sees its committed diff and can drop it or stop. A checkout on another branch [blocks publication too](../../tests/program/preview.test.mjs) | A comparison shows work that nobody accepted, or the owner changes the choices |
| A platform pushed first doesn't pin what hosted CI reads | A queued job can read a later commit. The order makes the commit available. A member's CI must still request the platform's commit by its hash | The host guarantees both commits as a pair |
| A pull request goes back to draft when a comment arrives after its request for ready lost the reply, whoever made it ready | The run records the request before it sends it, so it can't tell its own change from [one of a person](../../tests/github/pulls.test.mjs) at the same moment. To undo a needless draft takes a person one step, and a pull request that stays ready lets somebody merge work that lacks the comment | GitHub returns who made a pull request ready together with an ID of the request |
| Epics and programs deliver through separate code | They share `delivery`, `pullRequest`, and `setPulls` of [pulls.mjs](../../src/github/pulls.mjs). An epic pushes the reviewed commits with the platform first. After its merges, a program skips published commits and reads new comments before it marks pull requests as ready. One function would need a flag per difference | Both push the same commits in the same order |

### Provenance and access

| Finding | Reason | Reopen when |
| --- | --- | --- |
| The account of the workflows proves nothing about a comment or an issue | Every agent on the machine writes with it, and anybody can copy a marker. A record counts when T3's store has its request or the key of the settings signed it. The account can also change, so [the address of a comment](../../tests/github/said.test.mjs) counts and not who wrote it. A copied marker in an issue once [stopped another program](../../tests/commands/proof.test.mjs) | GitHub names the program behind a text, or the workflows get an account that no agent can use |
| The text of a comment has a random word and its place in the order | The words alone once identified a comment. After a lost reply, [a copy then chose the epic](../../tests/github/order.test.mjs) that a command found. An old copy also got a meaning from a request that never arrived. The order got lost in a new T3 and between different texts for the same marker. Nobody can prove a deletion. On 2026-12-26 an account deleted its own comment, and GitHub showed neither an event nor a gap in a count | GitHub takes an ID for a creation and shows each deleted comment |
| A program can print each credential it got | The run once put the token of an account [into the error of a failed comment](../../tests/github/gh.test.mjs). The name of a variable tells whether its value counts as one. A value below six characters stays, since a text would lose its own words. The run also parses data without a change, apart from that of `gh`. A password like `postgres` would otherwise change a command of the project | T3 keeps its credentials out of the environment of a workflow |
| A run stops at an issue that claims its marker without proof | After a lost reply the oldest claim once [got proof of its own](../../tests/github/issues.test.mjs), and with it another task. A random word in the text of the creation now proves the pending issue. The present text doesn't prove it, since people rewrite an issue and copy one. A run once took the copy and left its own. Without the first text, nobody can tell a copy from an issue of a lost store, and a guess damages one of them. A copy can also remain after somebody deleted the original. The run then needs GitHub to account for [each number before it](../../tests/github/issues.test.mjs) | GitHub takes an ID for a creation and returns the first result |
| The short id or the tag of a program doesn't direct a command | Another server can give the same id, and a person can start a run under any. A stop once ended [the program of another repository](../../tests/commands/proof.test.mjs). The issue in the store decides, and GitHub's parents at the moment of each act | T3 gives programs an ID of their own |
| The key of a run doesn't say who started it | A person can give a run of theirs [any key](../../tests/commands/proof.test.mjs), so a stop once ended a program at work. A key without a random word would also let a stranger take the place of a start whose [request got lost](../../tests/program/cancel.test.mjs) | T3 shows which run started another one |
| The creation of a milestone's or a task's issue takes no lock across runs | Its marker contains the ID of one run or one program, and a second run of a program ends before it creates one while the first works. A lock couldn't prevent a second issue, or a second comment, when GitHub carries out a failed request minutes later. The run then uses the issue it knows and leaves the other one without a parent | GitHub takes an ID for a creation and returns the first result, or two runs can share a marker |
| An issue that has had a parent before doesn't get one from a retry | After a lost reply, a retry took the issue that a person had detached [for a new one](../../tests/github/issues.test.mjs). GitHub counts the parents of an issue over its whole life | GitHub takes an ID for an attachment and returns the first result |
| An issue has no key of its own | Runs with different settings can work on one issue. With a key per issue, a command without a key [took the signature from a program at work](../../tests/github/github.test.mjs) | A server can run with one key alone |
| Trust in a person can end while their command waits | A paused step continues after hours. Each step that acts or answers reads the [list and the text again](../../tests/commands/proof.test.mjs) | T3 ends a run whose trigger lost its permission |
| A run waits once a writer of its task has left the list | A session can start days after the run took the text of the issue. The words of a comment can stay out of a brief. Without its task a session [has no work](../../tests/epic/trust.test.mjs). The people count who wrote the text that the run has, so an edit of the issue by somebody else stops nothing | A run can go on with another task |
| A trusted last editor doesn't clear a text | The sentence of a stranger stays when the owner corrects a comma beside it. The whole [history of edits](../../tests/github/trust.test.mjs) decides | GitHub shows who wrote each part of a text |
| A change to a part of a text needs a look at the history after it | GitHub takes the new text whatever the old one has become since the run read it. A repeated step once [put back what a person had replaced](../../tests/github/amend.test.mjs). For the same reason, the run leaves a finished issue alone, also one without its hidden lines. A person can come back to an earlier text, so the text of an edit doesn't show who wrote it. The store has each edit of a run from before it goes out, with its account. After a change of account, a run once took [its own edit for the words of a person](../../tests/github/amend.test.mjs) and lost theirs. A writer who comes before each edit would keep the run at work forever, so it stops after six and leaves the record for the next attempt. Under a shared account, nothing tells the text of a request that never arrived from the same text by a person. GitHub can also carry out a request long after it failed, when the run no longer looks | GitHub refuses an edit of a text that changed meanwhile |
| The time of an edit doesn't identify a text | GitHub gives it in seconds, and a second edit can come within the same one. So receipts hold a [digest](../../tests/github/github.test.mjs) | GitHub gives each revision an ID |
| A hook keeps reviews from writing, and the modes of T3 don't | Supervised mode waits for a person until the session times out. In auto mode, a helper of Codex wrote a file after its automatic reviewer approved the command. The sandboxes of both clients need user namespaces, which containers often refuse. Tried on 2026-12-25 with T3 0.1.17, Claude Code 2.1.355, and Codex 0.180.0 | T3 offers a mode that reads and never asks |

### Plans, sessions, and stands

| Finding | Reason | Reopen when |
| --- | --- | --- |
| Laws, presets, and the map bind a build. Other documents don't | An edit of the platform's overview keeps the approval of a plan, and a [changed law ends it](../../tests/epic/result.test.mjs) | Another document sets rules |
| Instructions for one role belong in its brief | Shared profiles sent the duties of a coder to reviewers. The brief adds the [part for a client](../../tests/loop/followup.test.mjs) to the coder alone | Clients can limit instructions to one role, native children included |
| A start alone doesn't prove that a session has its laws | Engineering Principles refuses the first message in a repository with a page it can't read. The client then ends the turn without a word, and T3 waits for the result. A live loop lost 30 minutes to such a review. Each run repeats the check of the presets [before each session and after each commit](../../tests/sessions/brief.test.mjs) | T3 reports a message that a hook refused |
| The codecs of T3 alone miss invalid replies | They drop unknown fields, so a premature reply or an extra field passed unseen. The [test runtime](../../tests/support/runtime.mjs) and the [trial](../../tests/trial/fakes.mjs) refuse such a reply before the journal gets it. The store of the test runtime does the same | T3 refuses unknown fields itself |
| The time of a CI run includes the wait for locks | A queued command can pass after a longer time than its budget. The report shows the total, and the signal of `timeout` decides whether the command [reached its limit](../../tests/loop/ci.test.mjs) | A decision needs the time in the queue, or the runner reports it |
| The preview for the owner has three states of a stand | No stand yet, so the preview may start one. None to start, after the checks stopped it or found no `stack-up`. The running stand. With the first two as one, a preview could restart a stand that the checks [stopped on purpose](../../tests/program/stand-owner.test.mjs) | The preview no longer starts a stand itself |

### Checks of this repository

| Finding | Reason | Reopen when |
| --- | --- | --- |
| `tests/lines.mjs` counts the lines of the Python and shell files, and the shared `check-file-lines` doesn't | The shared check knows a source file by its extension. The programs in `tests/trial/bin/` have none, so it would skip them | The shared check finds a script without an extension |
