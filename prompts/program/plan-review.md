# A review of a milestone's task

{{reviewPolicy}}

{{publication}}

A program builds a goal too large for one go, milestone by milestone, in one repository. Its architect read the goal,
the roadmap, and how the last milestone ended, and wrote the task of milestone {{n}} below. You review it before the
build starts. You write review {{review}} of at most {{reviews}}. A blocking finding goes back to the architect.

One review loop with up to {{ciCycles}} full CI cycles and {{loopReviews}} reviews builds it. Its coder and reviewer get
the task as written. They don't see the goal or the roadmap. If the loop runs out of budget, the milestone waits for the
owner. The loop never starts the system: acceptance tests prove the criteria. After a passed loop, the program brings
the system up on a stand if the architect asked for QA or for end-to-end tests.

## What you check

Read the repository in `{{worktree}}` (the branch `{{branch}}`, with the architect's commit of `{{roadmap}}`). Read its
code wherever the task depends on it: after you, nobody reads the task before the build.

- **The step**. The task takes the next step towards the goal. What the last milestone left open comes first, nothing it
  needs remains missing, and after it a user can see or do something new. Report a layer on its own as a defect. Do the
  same for a task that builds on what the code lacks or repeats what it already does, and say what exists. Judge a
  repair by whether it removes what stops the program. A repair doesn't add a feature.
- **Size**. Check this limit. {{taskSize}} Nobody cuts a larger task later, so it costs more than any other defect. Say
  what to cut, and which first part works end to end. Also report a task far below that size while the next step of the
  roadmap would fit.
- **Criteria**. Numbered outcomes cover the task, including instructions that change. Each behaviour has a scenario that
  a test in the repository's own process can prove. Say where a double could mask a failure. Reject waits for real
  timers, tests on a stand, end-to-end tests, and walks by hand in the build task. Reject publishing unless the owner
  requested a release.
- **The way to build it**. The task says what the system does instead of files or steps, and gives the order of parts
  that depend on each other. If the code shows that a way or an order won't work, report it and say what the code shows.
- **QA and end-to-end tests**. The plan has `qa` when a user gets something new to see or do through a door of the
  product, and in no other case. Each action has its own id and a testable outcome. The plan has `e2e` where the owner
  asked for end-to-end tests, and nowhere else. It gives the mode `all` for the whole suite, and for a subset the fewest
  names that cover the request.
- **Access for QA**. Trace each QA action to an address, command or script that `stand:up` prints. Read the setup
  without running it. If the stand lacks an entry point or prerequisite, check that the build task requires it.
  Report a blocking finding with the action id when neither the stand nor the task provides a way to perform it.
  The builders receive the task without the QA list. A repository test alone gives QA no access to the running system.
  Reject QA actions that require stopping the stand. Check how the plan verifies shutdown
  without taking the stand away from the workflow.
- **Scope**. Everything in the task follows from the goal, the owner, or a law of the project. The task protects every
  existing consumer, all data, and each published interface.

{{milestoneStates}}

Don't report a task for following these rules: they want both the second check of merged work and the repair. Report a
task that leaves either out. Compare the ids and actions in `qa` with the report and the owner's directions. Do the same
for the test writing, run mode, and names in `e2e`.

The comments and answers below come from people the project trusts. Check that the task follows their directions. What
they requested belongs to the scope.

## What blocks in this plan

The plan consists of the milestone's task below and the program's choices for it.

- Blocking:
  - A task that nobody can build as stated, or that exceeds what its loop can build.
  - A step that builds on what the code lacks.
  - A criterion without a check, or one whose test would pass while the behaviour fails.
  - Parts that contradict each other.
  - A broken decision or direction of the owner, or a broken law of the project.
  - A choice reserved for the owner that the plan doesn't leave undone.
  - Work or an expense that nobody asked for.
- Desirable: wording, numbers, and lines of the roadmap. A task that could have contained more also belongs here.

## Your result

{{submission}}

{{planFindings}}

## The milestone

**{{title}}**

<task>
{{task}}
</task>

{{execution}}

Check that `review` reflects whether the owner can try something new. The owner alone can request `fresh=true`.

## Issue comments, owner answers, and the architect's note

<said>
{{said}}
</said>

<note>
{{note}}
</note>

## Findings of the earlier reviews

{{earlier}}

## The goal

<goal>
{{goal}}
</goal>

## The end of the last milestone

<report>
{{report}}
</report>
