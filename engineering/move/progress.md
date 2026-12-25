# Progress

A session with a compacted context goes on from here. This page gives the newest state alone.

## Cycle 4, implementer turn

The [latest review](reviews/3.md) left seven findings open. Each one holds, so the review file has no objection.

### Done

| Finding | What holds now |
| --- | --- |
| 2 | The store shows which run started another one. A key that a workflow chooses ends in a random word. See `src/engine/keys.mjs` and `starterOf` |
| 21 | Each step toward a new epic checks the writer of the task as well: before it cancels, waits, stashes, starts, and closes the old issues |
| 23 | The clean-up follows what the run recorded before it made it. A copy, a file, and a folder have a random word or name from that record. See `src/engine/scratch.mjs` |
| 24 | The files of a run stay until the runs it started and all helpers have stopped |
| 29 | After a correction the first report never counts. A missing result or an unreadable answer of the plugin goes to the owner before CI |
| 30 | A run sends a random word with a new issue. Beside an issue with the marker alone, it stops and names what to check. `check-project` follows the same rule |
| 31 | The clean-up looks for runs by the settings they keep until their end and no longer through all folders |

An independent agent reviewed the changes and got around four of the fixes. Its findings led to the random words and to
these further fixes, each with a test that failed without it:

| Fault | What holds now |
| --- | --- |
| A run didn't wait for the helpers of a summary | It checks them as for every other session |
| `fromIssue: false` in the input hid the source of a task, and a blank new task ended the old epic first | An epic always records that its task came from the issue. The command refuses a task without text before it ends anything |
| Drop and merge changed a worktree that somebody had put in place of the program's | The program checks its own mark in the step that changes the worktree |
| The first edit of a new issue took back what a person had changed since | The run reads the issue first |
| A lost reply kept a pull request ready, and a repeated close closed a reopened issue | The run records the change before it sends it, and reads the state before it repeats a close |

A second agent reviewed the result and found these cases that the fixes had missed. Each has a test as well:

| Fault | What holds now |
| --- | --- |
| A copied lock, a moved copy, or a replaced file passed for the run's own | The registration of a copy has the random word too, and the record of a file has the digest of its content |
| When a program started twice at once, each run opened an issue | One run at a time looks for the issue and opens it |
| A repeated first edit of an issue failed, and a repeated close skipped an issue in another repository | The word goes after the edit alone, and the close includes the repository |
| `/t3 epic` ended the old epic before it looked at the project's new commit | It checks that commit first |
| A build or a merge could still change a replaced worktree between two of its steps | The program checks its mark right before each switch |

CI on slow runners failed twice for the tests themselves:

| Fault | What holds now |
| --- | --- |
| Trials that a test started together wrote one file in place, and one of them read it empty | Each writes the file beside it and then renames it |
| The scenario of a cancellation reached its limit of 20 seconds, as it had in cycle 3 | Two scenarios, `cancelled_epic` and `cancelled_program`, take about six seconds each in place of one with ten. The trial also waits for the end of each step at work before it asks T3. The report of a failure now has the steps from T3's journal |

After the last change of code, every scenario of `PRD.md` passed with real agents. See the [evidence](evidence.md).

### Next

The review of cycle 4 at the commit in [status.toml](status.toml).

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
   that instance stops with this reason.
9. This machine refuses user namespaces, so the sandboxes of Claude Code and Codex don't start here. The browser of QA
   starts with `T3CODE_SERVER_BROWSER_SANDBOX=0`.
10. On a runner of GitHub, `mise run check` took 174 to 291 of its 300 seconds in cycle 4. A slower runner could reach the
    limit. A scenario of the trial takes up to 10 of its 20 seconds here. Beside other heavy work on the machine, three of
    them once reached the limit.
11. On 2026-12-25 a test wrote a wrong name and address for commits into the owner's global Git settings for some minutes
    and restored them. The scenarios now refuse to run outside their own home.
