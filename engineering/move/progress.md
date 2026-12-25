# Progress

A session with a compacted context goes on from here. This page gives the newest state alone.

## Cycle 6, implementer turn

The [latest review](reviews/5.md) left seven findings open. Each one holds, so the review file has no objection.

### Done

| Finding | What holds now |
| --- | --- |
| 2 | Commands follow the parents that GitHub gives an issue at that moment. This covers epics too. A run that goes on with a program leaves runs alone that report elsewhere |
| 20 | `src/program/home.mjs` decides about the issue of a program for the run and for `check-project` |
| 30 | The run takes a pending issue when GitHub accounts for each number before it |
| 32 | The address of a closing comment stays in the store after the close |
| 34 | The record of a private file has the digest of its text before the text goes into the file |
| 36 | A session that writes needs the worktree as the run left it. This includes the coders of a loop and its CI |
| 37 | `src/github/texts.mjs` sends the title and the text of an issue once, and those of a pull request too |

Independent attacks followed on these changes. Each case they found has a fix with a test, apart from these:

- The recovery of a program takes over all uncommitted work in its worktree. The [decisions](../docs/decisions.md) have this
  limit.
- A run doesn't read the records that earlier commits of this cycle left in T3's store. No release contains those commits.

The [evidence](evidence.md) comes from the commit `3d0f98d`, the last one that changes code.

### Next

The reviewer turn of cycle 6.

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
10. On a runner of GitHub, `mise run check` took 143 to 204 of its 300 seconds with the new trial, and up to 240 before.
    A scenario of the trial takes up to 8 of its 20 seconds here. In cycle 6, other work held this machine at a load of about
    30 on nine processors. Under that load, the longest scenario took 17 seconds or ran out of time.
    This happened with the code from before the last change too. See the
    [measurements](../docs/tests.md#limits-of-a-scenario).
11. On 2026-12-25 a test wrote a wrong name and address for commits into the owner's global Git settings for some minutes
    and restored them. The scenarios now refuse to run outside their own home.
