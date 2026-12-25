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
| 14, 16, 17 | The prompts and records pass the prose rules without an exception for a group. No agent makes a choice that a rule reserves for the owner |
| 18, 19 | The closing comment gives its verdict once. The limit of a message includes its header |

### Next

1. Finding 15: finish the scheduler trial, with played clients for the new checks.
2. Finding 16: run the steps of `docs/install.md` and `docs/commands.md` from the start and record the result on the pages.
3. Repeat every scenario of the brief at the new commit, and write `evidence.md` anew. Prompts and code changed for all.
4. Hand over.

### To tell the owner

1. `~/.config/engineering-principles/trusted-users.toml` on this machine still lists `kvokka-agent`. The dotfiles already
   dropped it: `chezmoi apply` brings the change.
2. Engineering Principles has a private repository. This public one can't use its Git hooks or its Actions in
   CI, and a reader needs access to install it.
3. The Renovate app, the protection of `main`, and the settings of Actions need the owner.
4. The dotfiles will have to supply `t3-workflows/settings.toml`. It gives the instances, the language, the address of
   T3, the identity, and the repositories of the commands.
5. By the old rule, the workflows keep nothing for an older version. The plugin's law on migrations now adds an exception
   for the records a program goes on from. If the owner prefers the old rule, they can restore it.
6. The Codex homes of the owner's instances need the hook of `docs/install.md` before an `epic` or a `program` can start
   there, or the settings give the roles `architect` and `seam_reviewer` to Claude.
7. This machine refuses user namespaces, so the sandboxes of Claude Code and Codex don't start here.
