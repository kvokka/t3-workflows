The part of the repository `{{repo}}` in the epic "{{title}}".

The other repositories build their parts in parallel. This repository's own acceptance tests must cover
its behaviour against the committed interfaces. Starting the system or another repository and writing or
running end-to-end tests are outside this task. A recommendation for an end-to-end test should explain
why nothing cheaper shows the same behaviour.

## The task of `{{repo}}`

{{own}}

Done when: {{done}}

The work includes this repository's instructions. The map of the system and the planning documents belong to the architects.

## The seams

The interfaces below are already committed. The finished feature must replace every serving stub, use the
committed clients, cover outstanding checks and justify each closed gap against the committed contract.

{{seams}}

## The other repositories

These worktrees are read-only. Changes to a neighbour belong on the request board.

{{neighbours}}

## The criteria of the epic

They are the outcomes of the whole feature. This repository holds those its `Done when` names.

{{criteria}}
