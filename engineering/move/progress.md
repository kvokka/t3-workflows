# Progress

A session with a compacted context goes on from here. This page gives the newest state alone.

## After the tenth review

The loop of reviews ended with [cycle 10](reviews/10.md), and its verdict stands as written. The owner then asked in a separate session for a repair of all
its findings. Nobody has reviewed these fixes. The page at the commit `b02fc95` tells of cycle 10 itself.

| Finding | What holds now | Commit |
| --- | --- | --- |
| 50 | The look before a stash works in a folder of its own, which the store has on record. What others keep beside it stays, and the end of the run takes a folder that a stop left | `0f82287`, `48f8fef` |
| 51 | A recovery compares the creator and the repository right after its first look, before its first record, and under the lock. A merge, a switch, and the update of submodules do the same | `0f82287`, `48f8fef` |
| 52 | Each repository with a checkout at a path has a last word of its own there. The word of a loop from an earlier version counts in its repository alone | `0f82287` |
| 53 | The store has the decision whether a CI result counts for the commit, from right after the script. A replay takes it | `a908288` |
| 54 | Each attempt of a push of more work first takes all pull requests of the program back to draft. If GitHub refuses that, the commit stays off origin | `a1529d6` |
| 55 | A retry gives an issue its parent where GitHub has counted none so far. The step fails until GitHub answers, and leaves the issue alone | `3cf513f` |
| 56 | A run looks at its issue until T3 has the question, also after a restart behind the notice | `2fea2c2` |
| 57 | `tests/hooks.sh` installs and checks the Git hooks. The task file calls it by its path | `cbcfe2a` |
| 58 | A loop with both instances of the owner passed, see [Profiles](evidence.md#profiles). The next update of the plugin still needs the owner, see below | Outside this repository |
| 59 | A report without a pass gives the state of each pull request, and lists merged and closed ones apart | `090821f` |

The versions went to 105 for `review-loop` and `epic` and to 110 for `program`, since questions and reports have a new step.

This page had called some of these cases rare and left them as minor. The fixes cover these too.

## To tell the owner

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
   that instance stops with this reason. On 2026-12-27 the hooks of `codex-coder` had trust again, though the ledger of its program
   `codex-trusted` still names an earlier revision. That program can't renew this trust itself. The plugin has a link at
   `.claude/skills/port-from-jdx`, Codex leaves links out of an installed plugin, and the program then reports `missing signed files`.
   The [pull request](https://github.com/kvokka-agent/engineering-principles/pull/40) replaces that link with a file, and a bundle from its branch passes that
   check. The owner has to merge it and then update the plugin of this instance.
9. This machine refuses user namespaces, so the sandboxes of Claude Code and Codex don't start here. The browser of QA
   starts with `T3CODE_SERVER_BROWSER_SANDBOX=0`.
10. In cycle 10 the owner gave `mise run check` 600 seconds. A runner of GitHub took 142 to 404 of them. On this machine it depends on what
    else runs there, and one test still has 20 seconds. See the [measurements](../docs/tests.md#limits-of-a-scenario).
11. On 2026-12-25 a test wrote a wrong name and address for commits into the owner's global Git settings for some minutes
    and restored them. The scenarios now refuse to run outside their own home.
12. On 2026-12-26 a program named Entire put its own hooks into `~/.config/git/hooks` of this machine for some hours, and each commit failed
    there. The hooks have gone since, and the commits of cycle 10 went through those of the owner. Entire's hook for a push would send the logs
    of sessions once somebody sets it up in a repository. Nothing of that reached this one.
13. An RSA key can serve as `commands.identity` with at most 8,192 bits, since `age` refuses a longer one. The workflows refuse
    a signature with more than 3,000 characters, which no such key gives.
14. The fresh start of cycle 8 had left its T3 server at work on this machine. Cycle 10 stopped it. A test once
    committed into the local `main` here as well. Nobody pushed that, and the helper of the tests now refuses such a call.
15. The owner's instance `codex-coder` reads its key from the variable `MY_CLI_LLM_PROXY_API_KEY`. The T3 server that starts it
    needs this variable. Without it, each session there fails at once, and the run waits for the owner.
16. On 2026-12-27 the experiment of a reviewer wrote `test` as the name and address for commits into the owner's global Git settings. It
    had changed `HOME` and not `XDG_CONFIG_HOME`. For this reason, the eight commits from `626dd04` to `56690f0` show that name.
    Cycle 10 put both values back. To give these commits the right name, somebody has to force a push to `main`, which the owner decides.
