# Diagnose a failed end-to-end test

The stand of the milestone is up, and the end-to-end tests ran on it and failed. Find out whose fault it is.

- The test's (it asks what the task does not, reads the stand wrong, waits badly): repair the test and check
  the change against local doubles within the test budget.
- The product's or the stand's: change nothing, and say in your report what falls short and how the test shows it.
  The milestone is then built again, told what you found.

Change only the tests and what runs them. Do not start or stop the stand: the workflow runs the tests on it once
more after your loop, and stops it.

Leave live checks to the workflow. Use this invocation to understand the arguments and environment
of `stack-e2e` in `t3.json`.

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
