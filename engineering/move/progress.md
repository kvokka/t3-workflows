# Progress

A session with a compacted context goes on from here. This page gives the newest state alone.

## Cycle 10, implementer turn

The [latest review](reviews/9.md) left three findings open. Each one holds, so the review file has no objection.

### Done

| Finding | What holds now |
| --- | --- |
| 47 | Before a stash, a run looks at what stands in the place of each tracked file. It waits for a person where Git would delete something or couldn't restore it, and names the path |
| 48 | The commands of a stand come from the commit of the milestone. The working file has to match it before and after the read. The end-to-end tests run by the commit that their repair left |
| 49 | A loop puts the state of its checkout into the store right before each session and script, and again after it. The next loop reads this record and no result that T3 has cut |

The search for the same mistakes elsewhere found one more. A real merge of Git writes over ignored files despite
`--no-overwrite-ignore`, so the merge of a new plan looks first too.

### Next

1. Take in the independent reviews of the three fixes.
2. Repeat the live scenarios at the last commit that changes `workflows/`, and write the [evidence](evidence.md).
3. Measure the check, stop the servers, and hand over to the reviewer.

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
10. On a runner of GitHub, `mise run check` took 170 to 288 of its 300 seconds in this cycle, and 204 with the last change of the
    tests. The runners differ in speed, so a slow one can still exceed the limit. On this machine it depends on what else runs
    there. When other programs kept all nine processors busy, the last cycle's code ran out of time. The new code passed. Beyond
    that it can run out of time too. See the [measurements](../docs/tests.md#limits-of-a-scenario).
11. On 2026-12-25 a test wrote a wrong name and address for commits into the owner's global Git settings for some minutes
    and restored them. The scenarios now refuse to run outside their own home.
12. On 2026-12-26 a program named Entire put its own hooks into `~/.config/git/hooks` of this machine, at 09:01 and again at
    19:33 local time. Each commit fails there since then, because `prek` gets the wrong name of the hook. This turn commits through a copy of
    the same hooks with the right name, so each commit had its checks. `entire disable --uninstall` removes them. Its hook for a push would
    also send the logs of sessions once somebody sets Entire up in a repository. Nothing of that reached this one.
13. An RSA key can serve as `commands.identity` with at most 8,192 bits, since `age` refuses a longer one. The workflows refuse
    a signature with more than 3,000 characters, which no such key gives.
14. The fresh start of cycle 8 had left its T3 server at work on this machine. This turn stopped it. A test once
    committed into the local `main` here as well. Nobody pushed that, and the helper of the tests now refuses such a call.
15. The owner's instance `codex-coder` reads its key from the variable `MY_CLI_LLM_PROXY_API_KEY`. The T3 server that starts it
    needs this variable. Without it, each session there fails at once, and the run waits for the owner.
