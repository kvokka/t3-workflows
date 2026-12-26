# Progress

A session with a compacted context goes on from here. This page gives the newest state alone.

## Cycle 7, implementer turn

The [latest review](reviews/6.md) left six findings open. Each one holds, so the review file has no objection.

### Done

| Finding | What holds now |
| --- | --- |
| 36 | A run looks at when the paths of a checkout and its `HEAD` changed. Whatever came after the end of a session or a script belongs to a person, and the run asks before it goes on. The [architecture](../docs/architecture.md) has this under "Who changed a checkout" |
| 37 | An edit that restores a marker or a signature works on the newest text of the person and keeps the whole of it. T3's store has each such edit before it goes out. Without room for both, the run leaves the text alone and says why |
| 38 | The run tries every address the store knows for a task before it opens another issue. The check before a run does the same |
| 39 | The state that setup expects stays in the store until the script has begun |
| 40 | The suite and the trial start far fewer processes, and the played runs no longer start T3's command line to ask for each other. The full check passes three times in a row beside the work under which the last cycle's code failed. See the [measurements](../docs/tests.md#limits-of-a-scenario) |
| 41 | The test puts the writes of the server between the two queries of the reader by itself |

Independent attacks followed on these changes in two rounds. Each serious case they found has a fix with a test. The
[decisions](../docs/decisions.md) and the architecture have the limits that stay.

The [evidence](evidence.md) comes from the commit `517d67e`, the last one that changes the workflows.

### Next

The reviewer turn of cycle 7.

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
10. On a runner of GitHub, `mise run check` now takes 130 to 183 of its 300 seconds. On this machine it depends on what else
    runs there. When other programs kept all nine processors busy, the last cycle's code ran out of time. The new code passed.
    Beyond that it can run out of time too. See the [measurements](../docs/tests.md#limits-of-a-scenario).
11. On 2026-12-25 a test wrote a wrong name and address for commits into the owner's global Git settings for some minutes
    and restored them. The scenarios now refuse to run outside their own home.
12. On 2026-12-26 a program named Entire put its own hooks into `~/.config/git/hooks` of this machine. From 09:01 to 11:24
    local time, each commit failed there, since `prek` got the wrong name of the hook. Somebody has repaired this since then. Until
    then, this turn committed through a copy of the same hooks with the right name, so each commit had its checks.
13. The owner's instance `codex-coder` reads its key from the variable `MY_CLI_LLM_PROXY_API_KEY`. The T3 server that starts it
    needs this variable. Without it, each session there fails at once, and the run waits for the owner.
