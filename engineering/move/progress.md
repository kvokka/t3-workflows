# Progress

A session with a compacted context goes on from here. This page gives the newest state alone.

## Cycle 2, implementer turn

The [review of cycle 1](reviews/1.md) has 20 findings. Each one holds, so the review file has no objection.

### Done

| Findings | What holds now |
| --- | --- |
| 1 | A comment counts as a record when T3's store has its digest or the key of the settings signed it. See `src/github/proof.mjs` |
| 2 | Issue, trusted list, checkout, and run belong to the origin of the checkout, at every step of a command |
| 3, 4 | The whole history of edits decides about trust. Receipts and commands hold the digest of the exact text |
| 5 | A run opens an issue once the whole list of issues shows none of its own |
| 6 | No diagnostic of `connect-github.mjs` contains the address of the webhook |
| 7, 8 | A child takes the settings of the parent that reserved it. Models and efforts come from T3's catalog of each instance |
| 9, 10, 11, 12, 20 | The map, the checkout, the profiles, the programs, and the start of a continued program, each checked before a session |
| 13 | A session that judges work reads a copy of the commit, and a hook refuses every other tool, also to its helpers |
| 14, 16, 17 | The prompts and records pass the prose rules without an exception for a group. No agent makes a choice that a rule reserves for the owner. Four How-to pages and the Quickstart carry the record of a real walkthrough |
| 15 | Each scenario of the trial has its own process, home, and server. They run in a random order with a seed. One deadline covers a scenario from its entry to the end of its clean-up |
| 18, 19 | The closing comment gives its verdict once. The limit of a message includes its header |

The runs with real agents found eight more defects. [Evidence](evidence.md#before-the-counted-runs) lists them with
their commits.

### Next

The reviewer's turn of cycle 2. The test servers of this turn no longer run, and their folders are gone. The guides and
[Tests](../docs/tests.md#try-real-sessions) show how to start a new one.

### To tell the owner

1. `~/.config/engineering-principles/trusted-users.toml` on this machine still lists `kvokka-agent`. The dotfiles already
   dropped it: `chezmoi apply` brings the change.
2. Engineering Principles has a private repository. This public one can't use its Git hooks or its Actions in
   CI, and a reader needs access to install it.
3. The guides install the plugin from `kvokka-agent/engineering-principles`. `main` of `kvokka/engineering-principles` lags
   behind it and answers in a format without a version, which the workflows refuse.
4. The Renovate app, the protection of `main`, and the settings of Actions need the owner.
5. Steps 3 to 6 of `docs/connect-commands.md` need an account of T3 Connect. Nobody has run them as written.
6. The dotfiles will have to supply `t3-workflows/settings.toml`. It gives the instances, the language, the address of
   T3, the identity, and the repositories of the commands.
7. By the old rule, the workflows keep nothing for an older version. The plugin's law on migrations now adds an exception
   for the records a program goes on from. If the owner prefers the old rule, they can restore it.
8. The Codex homes of the owner's instances need the hook of `docs/clients.md` before an `epic` or a `program` can start
   there, or the settings give the roles `architect` and `seam_reviewer` to Claude.
9. After each update of Engineering Principles, Codex waits for the owner to trust its hooks again. Until then every run on
   that instance stops with this reason.
10. This machine refuses user namespaces, so the sandboxes of Claude Code and Codex don't start here.
11. On a runner of GitHub, `mise run check` took 196 to 244 of its 300 seconds. A slower runner could reach the limit.
12. On 2026-12-25 a test wrote a wrong name and address for commits into the owner's global Git settings for some minutes
    and restored them. The scenarios now refuse to run outside their own home.
