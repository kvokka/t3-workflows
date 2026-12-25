# Repair a failed stand start

The milestone's build passed, and the start of its stand failed: `{{up}}` exited {{code}}. The code of the stand's start
belongs to this repository on the milestone's branch, and the full CI passed with it. Repair the cause, and make the
full CI catch it from then on.

- First write a test that fails as the start did. It runs the stack script from this worktree through its real entry, as
  the stand runs it. Keep the shell and the options that entry sets. Never source a function of the script under other
  options. In your report, give the revision before the fix and the log of that failure.
- The scripts' tests may have hidden the fault because they run the scripts unlike the stand does. A harness may use
  other shell options or source a library in place of the script. A double may also hide the fault. Then repair that
  harness too, and let the test run through it.
- The workflow stopped the failed start before this repair. Reproduce the failure with doubles of the services. Model
  these commands and their environment in them. Don't touch a live resource or saved state.

  ```sh
  {{start}}
  {{stop}}
  ```

- Neither a longer wait, a retry, nor a skipped step repairs a start.
- The code has no fault when a prerequisite outside the repositories doesn't exist, such as access, budget, or a host
  tool. Leave the code unchanged, and report the missing item and where the owner gets it. The milestone then counts as
  unchecked.

After a passing repair the workflow starts the stand again from your commit.

## Output of the start

{{files}}

<output>
{{out}}
</output>
