# Diagnose a failed end-to-end test

The end-to-end tests failed on the running stand. The evidence must distinguish a test defect from a
product or stand defect.

- A test that misreads the stand, waits incorrectly or exceeds the task needs a repair verified against
  local doubles within the test budget. Only the tests and their runner may change.
- A product or stand defect needs a report explaining what falls short and how the test shows it.
  The code stays unchanged for a new build of the milestone.

Only the workflow controls the stand and runs live checks. It reruns the tests once and stops the stand.
The arguments and environment of `stack-e2e` in `t3.json` come from this invocation.

```sh
{{bare}} '<the command of stack-e2e> "$@"' sh {{run}}
```

## What the start of the stand printed

<stack>
{{stack}}
</stack>

## What the tests printed

<output>
{{out}}
</output>
