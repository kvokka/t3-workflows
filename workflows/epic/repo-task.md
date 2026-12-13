The part of the repository `{{repo}}` in the epic "{{title}}".

An epic builds one feature in several repositories at once, each by its own review loop, in parallel. This is the
loop of `{{repo}}`. Its task is this repository's part; the owner's request and the criteria of the whole epic are
below for context.

The epic does not start the system: this part is held by its own acceptance tests. Do not start the other
repositories to try this one against them: build to the seams as committed, and hold what this part must do with
its own acceptance tests.

No end-to-end test is written or run here, and the whole is not started: where the owner asked for such tests,
they are written in the root and run on the system's stand once the epic has ended. You may say in your report
that a change deserves one, and why nothing cheaper shows it.

## The task of `{{repo}}`

{{own}}

Done when: {{done}}

Plan the implementation here. Update the instructions this repository owns. Request any change a neighbour
owns through the board. Leave the system map and the program's planning inputs to their architects.

## The seams

The interfaces this repository shares with others in this epic. They were built and committed before this loop
started, and the loops of the other repositories build on them now. What this repository serves there answers from
a stub so far. Put the feature behind it and remove every stub. Use the committed clients for the interfaces
you consume. Verify the current files and cover any outstanding checks. Check each client's reasons for
closing gaps against the committed contract.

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
