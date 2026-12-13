# Project checks

Use the existing toolchain and branch policy. Keep working commands, coverage, secret scans, required jobs,
release checks, budgets and their failure semantics. Adapt the task names below to the project. Reconcile
conflicting gates with the owner before changing either. Never publish or deploy as part of the gate.

## Native Git hooks

Inspect `git config --show-origin --get-all core.hooksPath`, `git rev-parse --git-path hooks`, the active
hooks and the project's setup and prek files. A local config replaces the managed pre-commit fallback,
so merge its applicable guards, including staged gitleaks, before switching. Preserve repository hooks and
their stages. Use `stage_fixed: true` for deterministic formatters.
Enforce messages at Git's `commit-msg` stage for humans and agents alike.

Merge the [commit hooks](rules-code.md#commit-hooks) into `.pre-commit-config.yaml` by repository and
hook id. Keep existing pins and stages. Make setup repeatable in fresh clones and linked worktrees.
Run `prek prepare-hooks` during setup.

1. With the managed `~/.config/git/hooks` active, leave `core.hooksPath` in place. Both Git stages
   already dispatch to prek with the project's configuration.
2. With no configured hooks path, use `prek install` in migration mode. Preserve and exercise existing hooks.
3. With another hook manager or path, integrate both stages through that manager. Chain the existing
   checks and propagate every failure. Never replace a shared handler or redirect the hooks path. If the
   owner must install an integration, give exact files and steps and report the missing enforcement.

Exercise real `git commit` in a disposable synthetic clone and a linked worktree using the same setup.
Verify a bad subject fails specifically at Conventional Commit, a valid subject succeeds, formatting is staged
and a failing existing guard still blocks. Verify gitleaks runs. Do not put a secret in a fixture.

## Configure the gate

Merge scripts by name in strict JSON `t3.json`. Give every project exactly one nonblank `ci` command
that runs the full gate. Consolidate any separate system gate into the owning project without losing
checks. Keep unrelated scripts. Use `runOnWorktreeCreate: true` only for repeatable checkout setup.

```json
{
  "scripts": [
    { "name": "setup", "command": "mise run setup", "runOnWorktreeCreate": true },
    { "name": "ci-fix", "command": "mise run ci:fix" },
    { "name": "ci", "command": "mise run ci" }
  ]
}
```

1. Give the coder filtered test tasks that reject an empty filter. Prove they select the intended cases.
   Only the workflow or hosted CI runs full suites and lint. Keep the project's existing limits.
2. Put all safe mechanical fixes in commit hooks or a dedicated `ci-fix` script. Omit that script if
   hooks cover them all. On a clean tree it runs only pinned deterministic fixers, stages only the tracked
   files they fixed by explicit path, and fails on any tool or Git error. No blanket staging, tests,
   generators, commits or pushes. Separate safe edits from reporting residual lint findings. Where a tool
   combines these, use its fix-only mode. Keep the full check in CI.
3. Run all checks in `ci` without modifying tracked files or the index. Use check mode or a disposable copy
   for a formatter without one. In hosted CI verify the same fixes leave a clean tree and fail on drift.
   The loop checks the fix step on each new commit and runs the full gate on the final clean SHA.
4. Exercise a fixable violation, a remaining failure and a test that writes a fixture in a disposable project.
   Verify automatic staging is limited to the known fix and a failed test leaves the commit alone. Run full
   checks outside agent sessions. Preserve the failure and its log until the cause is fixed.

## Check the working copies

Run `node ~/.t3/workflows/lib/project.mjs` in the root checkout or its linked worktree. It reads the local
map, scripts and topic headers without running project commands. It resolves map paths from the main
checkout listed first by Git. With concurrent edits, pass each member's worktree by its map key.

```sh
node ~/.t3/workflows/lib/project.mjs --worktree worker=/path/to/worker-feature
```

Repeat `--worktree` for each additional member under development. Other members use their mapped paths.
Check the paths and revisions in the output against the intended changes. Local edits are included here.
The workflows start from commits. For a shared `base`, compare `git rev-parse --verify '<base>^{commit}'`
in each mapped project to the HEAD checked here. Without a base compare each project's HEAD.

Add equivalent checks to the project's CI using its own test framework. A job with one checkout can
validate local scripts, map syntax, field types, names and topic conditions. Verify Git paths and member
scripts where all checkouts are available. Keep machine paths and T3 access out of CI.

## Check the launch environment

On the launch machine, call `t3_project_list` for the target environment. Follow `nextCursor` as `cursor`
until null. Collect the `projects` entries for the mapped paths, including the root, across all pages.
Keep only `workspaceRoot`, `archivedAt` and `deletedAt` in a temporary JSON array outside the repositories.
Repeat the local command with the same worktrees and pipe that array to `--t3`.

```sh
node ~/.t3/workflows/lib/project.mjs --worktree worker=/path/to/worker-feature --t3 < "$projects"
```

Each project needs an active registration at the mapped absolute path. A matching title, tracked folder
or linked worktree is insufficient. If the list is unavailable, leave registration unverified. For each
missing project give the owner the exact `t3 project add '<absolute path>'` command on the launch host.
For an archived project, point to its entry in T3 and ask the owner to restore it. Recheck after changes.
