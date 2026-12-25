## A stand for this product

This repository has no scripts that start the system, so the workflow can check neither `qa` nor `e2e`. A milestone with
either has them written first, here in `platform`: put the rest of this section into its `task` as it is.

`t3.json` of the repository `platform` names two scripts for the whole system, `stack-up` and `stack-down`.

- `stack-up` starts every repository from the worktree that `STAND_REPO_PLATFORM` or `STAND_REPO_<NAME>` names. It returns
  once a user can reach the system, and prints how on standard output: addresses, credentials, commands. Its log goes to
  standard error, without credentials.
- `stack-down` removes everything `stack-up` made, also after half a start, and nothing else.
- Both get `STAND_ID`, which goes into the name of everything they make, and `STAND_STATE`, a private folder they share.
  Of the server's environment they get `PATH`, `HOME` and little more. The system picks its own free ports.
- Each can run twice: a second `stack-up` reuses what is there, a second `stack-down` ends well.
- Neither leaves a modified or untracked file in a worktree.
- Exit code 75 says that something no code can supply is missing. The end of standard error names it and how to get it.
