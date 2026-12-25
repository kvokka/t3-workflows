# Repair a failed stand start

The milestone's build passed, and the start of its stand failed: `{{up}}` exited {{code}}. The stand's start is code of
this repository on the milestone's branch, and the full CI passed with it. The repair addresses the cause, and from
then on the full CI catches it.

- The test that first fails as the start did runs the stack script as the stand runs it: its real entry, from this
  worktree, with the shell and the options that entry sets, never a function of it sourced under other options. Name in
  your report the revision before the fix and the log of that failure.
- When the scripts' tests hid the fault because they run them unlike the stand does (a harness with other shell options,
  a library sourced in place of the script, a double that hides the fault), repair that harness too, and let the test run
  through it.
- The workflow stopped the failed start before this repair. Reproduce the failure with doubles of the services, modelling
  these commands and their environment. Touch no live resource or saved state.

  ```sh
  {{start}}
  {{stop}}
  ```

- A longer wait, a retry, or a step skipped is no repair of a start.
- A prerequisite outside the repositories, such as access, budget or a host tool, is no fault of the code: leave the code
  unchanged, and report what is missing and where the owner gets it. The milestone then counts as unchecked.

After a passing repair the workflow starts the stand again from your commit.

## What the start printed

{{files}}

<output>
{{out}}
</output>
