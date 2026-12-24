# Repair a failed stand start

The milestone's build passed, and the start of its stand failed: `{{up}}` exited {{code}}. The stand's start is code of
this repository, the root, on the milestone's branch, and its loops' gate passed with it: a start that fails is a
defect that gate should have caught. The repair must address the cause.

## How it is repaired

1. The diagnosis needs evidence from the stack scripts, their output below and the tests that run them.
2. First a test, in the gate this repository's full CI runs, that fails on the current commit the way the start
   failed. It runs the stack script as the stand runs it: its real entry, from this worktree, with the shell and
   the options that entry sets (`set -euo pipefail` and the like), never a function of it sourced under other
   options. Required evidence includes the revision before the fix and the log of that failure.
3. Then the fix that turns it green, with the full CI green.

When the cause is that the scripts' tests run them unlike the stand does (a harness with other shell options, a
library sourced instead of the script run, a double that hides the fault), repairing that harness is part of the fix:
the test of step 2 then runs through it.

Forbidden, as no repair: a longer wait or timeout, a retry, a step skipped or disabled, `|| true`, a looser check,
an error silenced, anything that only makes the start look right. The failing test must precede the fix.

An external prerequisite such as access, budget or a host tool calls for a report of what is missing
and where the owner gets it. The code stays unchanged and the milestone counts as unchecked.

The workflow stopped the failed start before this repair. The filtered test must reproduce the failure
with service doubles, modelling these commands and their environment without touching live resources or saved state.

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
