# Diagnose a failed end-to-end test

The end-to-end tests failed on the running stand. The evidence must distinguish a test defect from a product or stand
defect.

- Repair a test that misreads the stand or exceeds the task, and one that waits in a wrong way. Verify the repair with
  local doubles within the test budget. The tests and their runner may change, and no other file.
- Report a product or stand defect. Explain where the system misses the task and how the test shows it. Leave the code
  unchanged for a new build of the milestone.

The workflow alone controls the stand and runs live checks. It reruns the tests once and stops the stand. The arguments
and environment of `stack-e2e` in `t3.json` come from this invocation.

```sh
{{bare}} '<the command of stack-e2e> "$@"' sh {{run}}
```

## Output of the tests

<output>
{{out}}
</output>
