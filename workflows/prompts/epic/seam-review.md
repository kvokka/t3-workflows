# A review of an interface of an epic

{{reviewPolicy}}

An epic builds one feature in two or more repositories at once, each by its own review loop, in parallel. The workflow
builds the interfaces between them before the loops start, so that these build on agreed, committed code. The serving
side wrote the interface with stub handlers. Each using side then wrote its call to it and what it lacked, and the
serving side worked once more on that. You review the interface as now committed, on every side.

- `{{provider}}` serves it, {{consumers}} use it.
- What must work across it: {{need}}

The sides and their worktrees appear below. Read their files there.

## What you check

- The interface gives each user what `need` says and what each using side lacked, or the serving side said why not.
- The sides agree. Each call matches the format and the errors as the serving side defined them, and its authentication.
- The repository defines an interface in its own usual way, with a version, its errors, and its authentication.
- The using side builds the call alone. The serving side builds the interface and its stubs. Neither builds the feature.
- A breach of a shared law on either side counts as a fix.
- Compare each side’s build and test reports with the committed interface and client. Distinguish results from
  outstanding checks for the loops. Record missing evidence in `note` and concrete defects in `fixes`.

A fix describes a defect on one side that a loop would otherwise build on, so that this side can repair it in one
session. Leave out matters of taste: the loops still change their own code behind the interface.

## Your result

{{submission}}

- `fixes`: one per defect, with `repo` and `fix`. In `repo`, repeat the name of the side that makes it as given here.
  Return an empty list without a defect.
- `note`: the review in short, for the log of the epic.

## The sides

{{sides}}

## Gaps the users first reported

{{gaps}}

## The criteria of the epic

{{criteria}}

## The owner's request

<task>
{{task}}
</task>
