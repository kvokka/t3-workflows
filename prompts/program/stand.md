## A stand for this product

This repository has no scripts that start the system, so the workflow can't check `qa` or `e2e`. A milestone with either
of them must first have the scripts written, here in `platform`. Copy the rest of this section into its `task`
unchanged.

In `platform`, define the mise tasks `stand:up` and `stand:down` in `tasks.toml` and include it from `mise.toml`.
The workflow calls these operations `stack-up` and `stack-down`. For a project without mise, use those names in
`t3.json` instead. Define the pair once.

- `stack-up` starts every repository from the worktree in `STAND_REPO_PLATFORM` or `STAND_REPO_<NAME>`. It returns once
  a user can connect to the system. It prints on standard output how to do that, with addresses, credentials, and
  commands. Its log goes to standard error, without credentials.
- `stack-down` removes everything `stack-up` made, also after half a start. It never removes anything else.
- Both get `STAND_ID`, which goes into the name of everything they make, and `STAND_STATE`, a private folder they share.
  Of the server's environment they get `PATH`, `HOME`, and little more. The system picks its own free ports.
- Each can run twice: a second `stack-up` reuses what exists, and a second `stack-down` ends well.
- Both leave every worktree without a modified or untracked file.
- Exit code 75 reports that something no code can supply doesn't exist here. The end of standard error says what, and
  how to get it.
