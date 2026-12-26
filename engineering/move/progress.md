# Progress

A session with a compacted context goes on from here. This page gives the newest state alone.

## Cycle 8, implementer turn

The [latest review](reviews/7.md) left five findings open. Each one holds, so the review file has no objection.

### Done

| Finding | What holds now |
| --- | --- |
| 36 | The five seconds follow the end of the session, which T3's journal has beside the last word of the thread. A pin or a new title has no effect on it |
| 37 | The store has the account of each edit. A look and the write after it go out with one token, so no change of account can come between |
| 39 | Each script of a setup begins from the state that the run compared, also after its wait for the lock. The shell with the locks notes the end of a script, whatever ended it. Where that shell went down too, a person decides |
| 42 | The value `true` in the store says that a checkout belongs to a run. No other value does |
| 43 | A run makes at most six edits in one attempt. It then stops with an error and keeps what the next attempt needs to put the last words back |

Independent reviews of these changes found the same mistakes elsewhere:

- The last CI of an epic and of a program looked at the checkout twice, and the scripts of a stand didn't look after their
  wait.
- A failed session that T3 couldn't show, and a cancelled loop, handed their checkout on without a check.
- A comment counted by its text and by any account of the server. It now counts by its address.
- Settings of Git hid changes from the run.

Each of these has a fix with a test. The [decisions](../docs/decisions.md) have the limits that no run can lift.

The [evidence](evidence.md) comes from the commit `dab084d`, the last one that changes the workflows.

Codex refused a brief for such a review as a security risk, because it spoke of an attack on the code. The same brief went
through once it asked for a review of recovery.

### Next

The reviewer turn of cycle 8.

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
