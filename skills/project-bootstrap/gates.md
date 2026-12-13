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
For a member with shared checks, exercise a staged `ci-fix` change and its actual commit hook in the
linked worktree. Require the same verified root SHA in both phases and in CI. Confirm the hook
refuses a missing or mismatched root. Exercise the member's [manual commit instructions](development.md#manual-commits-with-shared-checks)
against the [shared check rules](rules-system-topics.md).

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

## Shared checks

For each shared check, verify its consumers in `epic.json` against the actual imports. In disposable
repositories, break the check for an unchanged member. Its gate must fail. A roadmap-only edit must
leave unrelated members out. Also modify the temporary root from a fixer and a hook, separately.
Both runs must refuse the result even with an unchanged root SHA.

Wire the project's hosted job to a trusted trigger that supplies the reviewed pair of full SHAs.
A reviewed pin in the member commit can supply the root input. If a new root requires another pair,
queue a new job. Publishing the root first makes its commit available but sends no job inputs.
Use the project's read-only root URL and a fresh member checkout at the requested commit. Adapt this
example to the existing CI and record the pair on the job result for that member commit.

```sh
set -eu
: "${MEMBER_SHA:?}" "${EPIC_ROOT_SHA:?}" "${ROOT_URL:?}"
EPIC_ROOT=$(mktemp -d)
export EPIC_ROOT EPIC_ROOT_SHA
trap 'rm -rf "$EPIC_ROOT"' EXIT
git -C "$EPIC_ROOT" init -q
git -C "$EPIC_ROOT" fetch -q --no-tags --depth=1 -- "$ROOT_URL" "$EPIC_ROOT_SHA"
git -C "$EPIC_ROOT" checkout -q --detach FETCH_HEAD
verify_checkout() {
  head=$(git -C "$1" rev-parse --verify HEAD)
  test "$head" = "$2"
  changes=$(git -C "$1" status --porcelain --untracked-files=all)
  test -z "$changes"
}
verify_pair() {
  verify_checkout . "$MEMBER_SHA"
  verify_checkout "$EPIC_ROOT" "$EPIC_ROOT_SHA"
}
verify_pair
printf 'member=%s root=%s\n' "$MEMBER_SHA" "$EPIC_ROOT_SHA"
mise run ci
verify_pair
```

Test the job with local remotes. Queue a pair, advance the root before starting and verify that the
job uses the queued commit or fails. Missing, unavailable or mismatched SHAs must fail closed.
In separate runs change a tracked file, stage a change or leave an untracked file in each checkout.
Verify the job rejects each change, even when the gate exits successfully.

## Stand scripts

Exercise the [stand contract](development.md#stand) in the root gate. Run the actual `t3.json`
commands in separate shells with the workflow's minimal environment and isolated service doubles.

- Check both root variables with and without a map. Verify the supplied paths for all mapped services.
  In a cloud setup, order builds twice, then change the root SHA and order again. Only the missing
  image should be requested. Only the build process may receive the test token.
- Start neighbouring IDs. Interrupt one after allocating a resource, then repeat startup with the
  same `EPIC_ID` and `EPIC_STATE`. Lose a successful reply and repeat again. Inspect the service
  double's inventory for duplicates and preserved IDs. Stop once from a fresh checkout of the start
  commit. Verify the inventory is empty for that ID and the neighbour still answers.
- Stop a partial start directly. Repeat the stop and check success. Inject a removal failure,
  check the nonzero status and retry cleanup. Verify the neighbour after each case.
- Check readiness and its timeout, stdout and stderr separately, private state and absence of
  credentials from logs and evidence. Run named tests and discovery without arguments. Verify
  E2E neither starts nor stops services.
- Fail a test after it changes a synthetic order. Lose its reply and run the same selection as a
  separate invocation on the same stand with the same `EPIC_STATE`. Require the same failure and
  keep each attempt's logs. Repair the defect and verify the selection passes.
- Simulate missing prerequisites, check exit 75 and actionable stderr, and distinguish a product
  failure. Stop the remaining stand and verify cleanup.

## First cloud apply

When the infrastructure and store checks work against doubles, commit the inventory, infrastructure,
checks, recipient configuration and owner guide together on the review branch. Keep secret scanning
and all commit hooks active. Verify that missing required values still fail the gate by name.
Leave that result visible and pause before merge or deployment.

Give the infrastructure owner the exact commit, diff, guide and inventory links, account checks,
cost and resource scope, and the command to obtain that revision. Use the project's authorized
review channel or a local Git bundle when the branch cannot be published. Include the steps to
verify the SHA, run the first apply, recover a partial apply and add the encrypted values.
The owner returns the commit containing the encrypted files and the non-secret verification results.
Never ask for plaintext, private keys or decrypted output.

Resume on that commit after verifying its ancestry. Check the store and each consumer's decrypt
permissions without decrypting. Require the complete external gate on the resulting SHA before
merge. If any required value is still absent, keep the gate red and return to the owner step.

## Check the working copies

Run `node ~/.t3/workflows/lib/project.mjs` in the root checkout or its linked worktree. It reads the local
map, scripts and topic headers without running project commands. It resolves map paths from the main
checkout listed first by Git. With concurrent edits, pass each member's worktree by its map key.

```sh
node ~/.t3/workflows/lib/project.mjs --worktree worker=/path/to/worker-feature
```

Repeat `--worktree` for each additional member under development. Other members use their mapped paths.
Check the paths and revisions in the output against the intended changes. Local edits are included here.

## Check the selected base

For handoff add `--base <ref>` with the exact workflow input (default `HEAD`). For a new start the
command resolves the base in each main checkout. A linked worktree supplies the working files for comparison.
For a program with a goal file, pass its root-relative path as `--goal <file>`. This selects `HEAD`
when you omit `--base`. Omit `--goal` for a text goal.
The selected commit must contain the nonblank file without symlinks. Bootstrap compares it with the
working copy. The launch check reads only the commit. A continuation can resume after retiring `PRD.md`.

```sh
node ~/.t3/workflows/lib/project.mjs --system root,worker --base feature --worktree worker=/path/to/worker-feature
```

For a continuation add `--program <id>` on the launch host. Add `--issue <program issue URL>`
for a GitHub program. Otherwise the check reads local T3 records. Run from a root checkout
whose inputs match the selected program commit. The check can fetch missing objects from
origin without changing branches. Where the program branch is missing on both sides, a
known member uses its recorded starting commit. A new member uses the original `--base`.
Leave branch creation and verification of accepted milestones to recovery.

```sh
node ~/.t3/workflows/lib/project.mjs --program p --base HEAD --system root,worker --goal PRD.md
```

Check the reported program route (`review-loop` or `epic`) and each starting SHA. A different working
HEAD is reported. For a system pass the exact comma-separated repository names from the agreed
overview to `--system`, including `root`. Take this list independently of `epic.json`. Any member
requires the epic route and a matching map. For a single repository with shared documents,
`--system root` allows the review-loop route without a map. The option requires nonempty regular files
`engineering/system/rules.md` and `engineering/system/overview.md`. Omit it for a project without
shared rules. Both modes check any shared files present on either side. A missing gate, invalid
topic or mismatch in the map, scripts, rules, overview or topics fails handoff, including ignored
files. Commit the intended inputs and check the launch base again.

Check each warning about a `sharedChecks` path missing at the selected root commit. Correct typos
and missing commits. A declaration for a future input can stay. [Exercise the actual consumers](#shared-checks)
even when every declared path exists.

Add equivalent checks to the project's CI using its own test framework. A job with one checkout can
validate local scripts, map syntax, field types, names and topic conditions. Verify Git paths and member
scripts where all checkouts are available. Keep machine paths and T3 access out of CI.

## Check a standalone member

For a standalone review loop with shared checks, run this in the system root.

```sh
node ~/.t3/workflows/lib/project.mjs --member /path/to/worker-feature --base rules-v2
```

Here `--base` selects only the root commit, by branch or SHA (default `HEAD` in the main checkout).
Its committed map must list the member's main checkout. The check reads the member's gate at its
own worktree HEAD and compares it with the working file. For a one-off gate pass the loop's
`ci` input as `--ci <command>` instead. Verify the returned paths and `memberHead`. Include the returned `shared`
object with its main root path and full SHA in the launch instructions. Keep the member's review
base separate. For epic and program use the [selected base check](#check-the-selected-base).

## Check the launch environment

On the launch machine, call `t3_project_list` for the target environment. Follow `nextCursor` as `cursor`
until null. Collect the `projects` entries for the mapped paths, including the root, across all pages.
Keep only `workspaceRoot`, `archivedAt` and `deletedAt` in a temporary JSON array outside the repositories.
For a standalone loop check the member's `project` against the array directly.
For epic or program repeat the selected base check with the same worktrees and pipe that array to `--t3`.

```sh
node ~/.t3/workflows/lib/project.mjs --system root,worker --base feature --worktree worker=/path/to/worker-feature --t3 < "$projects"
```

Each project needs an active registration at the mapped absolute path. A matching title, tracked folder
or linked worktree is insufficient. If the list is unavailable, leave registration unverified. For each
missing project give the owner the exact `t3 project add '<absolute path>'` command on the launch host.
For an archived project, point to its entry in T3 and ask the owner to restore it. Recheck after changes.
