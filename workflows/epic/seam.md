# A seam of an epic

A seam is an interface between repositories. Build only the interface before each repository's review loop
implements its feature. Leave published instructions to that loop.

You are the session of `{{repo}}`, which {{role}} the interfaces listed below. Work through them in plan order.
Read the actual code on both sides. Keep the results separate even when calls share a client or commit.

<contracts>
{{contracts}}
</contracts>

You work in `{{worktree}}`, on the branch `{{branch}}`. Commit there; push nothing. You change only this repository;
the worktrees of the others are yours to read.

{{commits}}

## What you build

{{work}}

Check that your changes build and pass filtered tests. Leave whole suites, lint and full CI to the loop.
For runs whose output you would only read, name in `checks` what the loop should check between sessions.
Stay with work only you can drive, such as probing a service you start. Make the decisions in your scope.

Use your repository's task for context.

<own>
{{own}}
</own>

## Your result

Submit it once. A turn that ends while your background work still runs submits nothing; the workflow waits through
{{quiet}} of silence.

Return `contracts` with one entry for each listed seam, giving the complete current state after your changes.

- `seam` is the number in the heading. Keep it unchanged.
- `summary` gives the operations, inputs, answers, errors, authentication and commit the next session needs.
- `files` lists the files defining your side, relative to your repository.
- In `checks`, give focused results with the revision tested and log path when available. Mark outstanding
  checks for the loop explicitly.
{{gaps}}

## The rules of the system

They bind this repository beside its own. A topic not given here binds the work that comes under its line: read its
file first.

{{rules}}

## The other repositories

{{neighbours}}

## The criteria of the epic

{{criteria}}

## The owner's request

<task>
{{task}}
</task>
