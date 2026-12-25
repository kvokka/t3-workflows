The part of the repository `{{repo}}` in this epic: {{title}}

The other repositories build their parts in parallel. This repository's own acceptance tests must cover its behaviour at
the committed interfaces. Neither starting the system or another repository nor writing or running end-to-end tests
belongs to this task. A recommendation for an end-to-end test should explain why nothing cheaper shows the same
behaviour.

## The task of `{{repo}}`

{{own}}

Done when: {{done}}

The work includes this repository's instructions. The map of the system and the planning documents belong to the
architects.

## The interfaces

The repositories have already committed the interfaces below. The finished feature must replace every serving stub and
use the committed clients. It must also cover outstanding checks and justify each closed gap from the committed
contract.

{{seams}}

## The other repositories

This task can read these worktrees and never writes to them. Changes to a neighbour belong on the request board.

{{neighbours}}

## The criteria of the epic

They describe the outcomes of the whole feature. This repository proves those its `Done when` lists.

{{criteria}}
