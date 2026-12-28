# The interfaces of an epic

The plan calls an interface between repositories a `seam`. Build the interface and nothing else, before each
repository's review loop implements its feature. Leave published instructions to that loop.

You work for `{{repo}}`, which {{role}} the interfaces listed below. Work through them in plan order. Read the actual
code on both sides. Keep the results separate even when calls share a client or commit.

<contracts>
{{contracts}}
</contracts>

You work in `{{worktree}}`, on the branch `{{branch}}`. Commit there, and never push. Change this repository alone. Read
the worktrees of the others as you need.

{{commits}}

## What you build

{{work}}

Check that your changes build and pass filtered tests. Leave whole suites, lint, and full CI to the loop, and list in
`checks` what it should check. Make the decisions in your scope yourself. If a law, a decision of the owner, or the plan
reserves a choice for the owner, leave it undone and say so in `summary`.

Use your repository's task for context.

<own>
{{own}}
</own>

## Your result

{{submission}}

Return `contracts` with one entry for each listed interface. It gives the complete current state after your changes.

- `seam` repeats the number in the heading.
- `summary` gives the operations, inputs, answers, errors, and authentication the next session needs. Leave the checkout
  clean. The workflow records the commit.
- `files` lists the files defining your side, relative to your repository.
- In `checks`, give focused results with the revision tested and log path when available. Mark outstanding checks for
  the loop in words.
{{gaps}}

## The other repositories

{{neighbours}}

## The criteria of the epic

{{criteria}}

## The owner's request

<task>
{{task}}
</task>
