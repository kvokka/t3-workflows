# Progress

A session with a compacted context goes on from here. This page gives the newest state alone.

## Cycle 5, implementer turn

The [latest review](reviews/4.md) left eight findings open. Each one holds, so the review file has no objection.

### Done

| Finding | What holds now |
| --- | --- |
| 2 | A command acts on the runs that report to its issue or to a parent of it. The issue in the input of a run decides, or else the one in the store. The tag and the short id give the runs to look at. See `reporters` in `src/program/issue.mjs` |
| 21 | Before each word on GitHub and each reaction, the workflow reads the list of trusted users again. The report of what took effect still goes out |
| 23 | The place in Git's registration shows a move of a copy, also without its drive |
| 30 | A run knows its pending issue by the text of the creation, which GitHub keeps. It leaves copies alone and keeps what people wrote |
| 32 | A repeated close reads back through all events to its own comment or a reopening. Without them it closes nothing |
| 33 | The child checks who made the worktree that it gets, also under the lock of the switch. Each session that writes starts with the same check |
| 34 | The record of a private file or folder has its inode number and the time of its creation. Everything else in its place stays, and the log lists it |
| 35 | Each wait of the trial reads its own run in T3's journal. The longest scenario needs 13 seconds of processor time in place of 22 |

Independent agents then attacked the changes in two rounds. Their findings led to these further fixes, each with a
test that failed without it:

| Fault | What holds now |
| --- | --- |
| While GitHub failed, commands didn't see a program that a person had started again | It gets its tag from the store before the first call. One whose program reports elsewhere stops without it |
| A program with the link of a comment as its issue stopped after its first milestone | Runs and commands compare repository and number |
| A repeated close didn't know its comment once somebody had edited or deleted it, also when one step closes more than one task | The store keeps the address of the comment until the end of the step |
| A lost reply after the creation cost a person's first edit of a task | The run keeps the text of a new issue until it has edited it once |
| The issue heard nothing of what a command had done before its writer lost the trust | The reply says what took effect |
| A link at the old place of a moved copy led to its registration. A copy or registration that this user can't read stopped every review in the repository | The clean-up follows no link there, and skips what it can't read |
| A record of the version before stopped `/t3 resume` | The clean-up leaves the file of such a record and goes on |
| A correction after a commit started without a check of the worktree, and so did the scripts of a stand and the final CI | They check it first |
| A session cut short in a rebase paused the run | The next session ends the rebase |

After the last change of code, every scenario of `PRD.md` passed with real agents. See the [evidence](evidence.md).

### Next

The review of cycle 5 at the commit in [status.toml](status.toml).

### To tell the owner

1. Engineering Principles has a private repository. This public one can't use its Git hooks or its Actions in
   CI, and a reader needs access to install it.
2. The guides install the plugin from `kvokka-agent/engineering-principles`. In cycle 2, `main` of
   `kvokka/engineering-principles` lagged behind it and answered in a format without a version, which the workflows refuse.
3. The Renovate app, the protection of `main`, and the settings of Actions need the owner.
4. Steps 3 to 6 of `docs/connect-commands.md` need an account of T3 Connect. Nobody has run them as written.
5. The dotfiles will have to supply `t3-workflows/settings.toml`. It gives the instances, the language, the address of
   T3, the identity, and the repositories of the commands.
6. By the old rule, the workflows keep nothing for an older version. The plugin's law on migrations now adds an exception
   for the records a program goes on from. If the owner prefers the old rule, they can restore it.
7. The Codex homes of the owner's instances need the hook of `docs/clients.md` before an `epic` or a `program` can start
   there, or the settings give the roles `architect` and `seam_reviewer` to Claude.
8. After each update of Engineering Principles, Codex waits for the owner to trust its hooks again. Until then every run on
   that instance stops with this reason. The program `codex-trusted` of the owner's instance `codex-coder` does this by
   itself at the start of a session there. After an update, start one session on that instance first.
9. This machine refuses user namespaces, so the sandboxes of Claude Code and Codex don't start here. The browser of QA
   starts with `T3CODE_SERVER_BROWSER_SANDBOX=0`.
10. On a runner of GitHub, `mise run check` took 143 and 198 of its 300 seconds with the new trial, and up to 240 before.
    A scenario of the trial takes up to 8 of its 20 seconds here, and up to 15 beside other builds with a load of 19 to 42.
    At a load of 70 on nine processors, one of eleven still ran out of time. See the
    [measurements](../docs/tests.md#limits-of-a-scenario).
11. On 2026-12-25 a test wrote a wrong name and address for commits into the owner's global Git settings for some minutes
    and restored them. The scenarios now refuse to run outside their own home.
