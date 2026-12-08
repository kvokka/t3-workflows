The part of the repository `{{repo}}` in the epic "{{title}}".

An epic builds one feature in several repositories at once, each by its own review loop, in parallel. This is the
loop of `{{repo}}`. Its task is this repository's part; the owner's request and the criteria of the whole epic are
below for context.

The system is put together once, after every loop has ended: it is started whole, and a QA agent reports what it
shows for those criteria. That step is not this loop's. Do not start the other repositories to try this one against
them: build to the seams as committed, hold what this part must do with its own acceptance tests, and let the run
reach that step. What it finds comes back as a task.

An end-to-end test, a start of the whole included, is written and run only when your task names it: the owner
asked for it. You may say in your report that a change deserves one, and why nothing cheaper shows it; you start
none on your own. When the task names one, the repository that holds the scripts that start the system runs them
on the worktrees as they are, with an `EPIC_ID` of its own for what they create (never the epic's, which the run's
own starts use), and stops what it started. A neighbour that does not come up there is a request to it.

## The task of `{{repo}}`

{{own}}

Done when: {{done}}

How to build it is yours to plan: the architect of the epic saw this repository only from above. What this part
changes in how the product works is described in this repository's own documents, by its rules of documentation,
never in the system's `docs/system/`: that holds the map, the shared rules and the glossary.

## The seams

The interfaces this repository shares with others in this epic. They were built and committed before this loop
started, and the loops of the other repositories build on them now. What this repository serves there answers from
a stub so far: this loop puts the feature behind it and leaves no stub.

{{seams}}

## The other repositories

Yours to read, never to change or to run: read there how a neighbour's side works, to write this side for it,
instead of guessing it. A neighbour that looks wrong is a request to it, not yours to take apart.

{{neighbours}}

## The criteria of the epic

{{criteria}}

## The owner's request

<request>
{{task}}
</request>
