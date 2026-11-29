The part of the repository `{{repo}}` in the epic "{{title}}".

An epic builds one feature in several repositories at once, each by its own review loop, in parallel. This is the
loop of `{{repo}}`. Its task is this repository's part; the owner's request and the criteria of the whole epic are
below for context, and a QA agent judges those criteria against the running system once every loop has passed.

## The task of `{{repo}}`

{{own}}

Done when: {{done}}

How to build it is yours to plan: the architect of the epic saw this repository only from above.

## The seams

The interfaces this repository shares with others in this epic. They were built and committed before this loop
started, and the loops of the other repositories build on them now.

{{seams}}

## The other repositories

Yours to read, never to change: read there how a neighbour's side works instead of guessing it.

{{neighbours}}

## The criteria of the epic

{{criteria}}

## The owner's request

<request>
{{task}}
</request>
