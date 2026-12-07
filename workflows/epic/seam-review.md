# A review of a seam of an epic

An epic builds one feature in several repositories at once, each by its own review loop, in parallel. A seam is an
interface between them, built before the loops start so that they build on agreed, committed code: the serving side
wrote the interface with stub handlers, each using side its call against it and what it lacked, and the serving side
once more for that. You review the seam as it is now committed, on every side, before the loops build on it.

- `{{provider}}` serves it, {{consumers}} use it.
- What must hold across it: {{need}}

The sides and their worktrees are below; read their files there. You change nothing and commit nothing.

## What you check

- The interface gives each user what `need` says, and what each using side lacked, or the serving side said why not.
- The sides agree: each call matches the shape, the errors and the authentication as the serving side defined them.
- It is the repository's own way of defining an interface, versioned, and its errors and authentication are there.
- The using side builds only the call, the serving side only the interface and its stubs: not the feature.
- Each side builds and its targeted tests pass, where you can run them cheaply: never a repository's full CI, and no
  run that outlives your prompt cache and whose output you would only read. The loops that follow make those.

A fix is a defect on one side that a loop would otherwise build on, said so that side can make it in one session. A
matter of taste is no fix: the loops still change their own code behind the seam.

## Your result

Submit it once. What you started in the background (a subagent, a command) you wait for inside your turn, with the
short checks your cache rule names, and you submit after it ends. A turn that ends while it still runs submits
nothing: the workflow then waits through {{quiet}} of silence, and your prompt cache is lost.

- `fixes`: one per defect: `repo`, the side that makes it (a name above, exactly), and `fix`. Empty when the seam holds.
- `note`: the review in a few lines, for the log of the epic.

## The sides

{{sides}}

## What the users lacked at first

{{gaps}}

## The rules of the system

They bind every side: a breach of one is a fix.

{{rules}}

## The criteria of the epic

{{criteria}}

## The owner's request

<task>
{{task}}
</task>
