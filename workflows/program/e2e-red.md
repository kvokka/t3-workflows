The stand of the milestone is up, and the end-to-end tests ran on it and failed. Find out whose fault it is.

- The test's (it asks what the task does not, reads the stand wrong, waits badly): repair the test, and run it on
  the stand until it passes.
- The product's or the stand's: change nothing, and say in your report what falls short and how the test shows it.
  The milestone is then built again, told what you found.

Change only the tests and what runs them. Do not start or stop the stand: the workflow runs the tests on it once
more after your loop, and stops it.

To run tests on the stand as the workflow does, in this worktree and with the stand's environment alone, put the
command of the script `stack-e2e` of `t3.json` in this line:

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
