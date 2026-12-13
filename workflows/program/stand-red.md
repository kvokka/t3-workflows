# Repair a failed stand start

The milestone's build passed, and the start of its stand failed: `{{up}}` exited {{code}}. The stand's start is code of
this repository, the root, on the milestone's branch, and its loops' gate passed with it: a start that fails is a
defect that gate should have caught. Find its cause in the code and repair the cause, not the symptom.

## How it is repaired

1. Find the cause: read the stack scripts, what the start printed (below, and the files named there) and the tests
   that run those scripts.
2. First a test, in the gate this repository's full CI runs, that fails on the current commit the way the start
   failed. It runs the stack script as the stand runs it: its real entry, from this worktree, with the shell and
   the options that entry sets (`set -euo pipefail` and the like), never a function of it sourced under other
   options. The coder runs it on the current commit and reports that revision and the failure log so the
   reviewer can verify what failed.
3. Then the fix that turns it green, with the full CI green.

When the cause is that the scripts' tests run them unlike the stand does (a harness with other shell options, a
library sourced instead of the script run, a double that hides the fault), repairing that harness is part of the fix:
the test of step 2 then runs through it.

Forbidden, as no repair: a longer wait or timeout, a retry, a step skipped or disabled, `|| true`, a looser check,
an error silenced, anything that only makes the start look right. A review sends back a change of that kind, and one
without the test that fails first.

When the cause is something no code of the repositories gives (an access, a budget, a tool of the host), change
nothing, and say in your report what is missing and where the owner gets it: after a loop that changed nothing the
milestone counts as not checked, and your report goes to who plans the next one.

The workflow stopped the failed start before this repair. Reproduce the failure with service doubles in a
filtered test. Model these commands and their environment without touching live resources or saved state.

```sh
{{start}}
{{stop}}
```

After a passing repair the workflow starts the stand again from your commit.

## What the start printed

{{files}}

<output>
{{out}}
</output>
