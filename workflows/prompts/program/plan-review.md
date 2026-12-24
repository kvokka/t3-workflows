# A review of a milestone's task

{{reviewPolicy}}

{{publication}}

A program builds a goal too large for one go, milestone by milestone, in one repository. Its architect read the goal, the
roadmap and how the milestone before ended, and wrote the task of milestone {{n}} below. You review it before anything is
built. This is review {{review}} of at most {{reviews}}: a blocking finding goes back to the architect.

One review loop with up to {{ciCycles}} full CI cycles and {{loopReviews}} reviews builds it. Its coder and reviewer get
the task as written, without the goal or the roadmap. If the loop runs out of budget, the milestone waits for the owner.
The loop starts no system: acceptance tests hold the criteria. Once it passed, the program brings the system up on a stand
when the architect asked for QA or for end-to-end tests.

## What you check

Read the repository in `{{worktree}}` (the branch `{{branch}}`, with the architect's commit of `{{roadmap}}`) and its code
wherever the task leans on it: you are the last to read it before it is built on.

- **The step**: it is the next one towards the goal. What the milestone before left open comes first, nothing it needs is
  missing, and after it a user can see or do something new. A layer on its own is a defect, and so is a task that builds
  on what the code does not have or already does: say what is there. A repair is judged by whether it removes what holds
  the program back, and adds no feature.
- **Size**: {{taskSize}}. Nothing cuts a task that is larger: it is the most costly defect. Name what to cut, and which
  first part works end to end. A task far below that while the next step of the roadmap would fit is a defect too.
- **Criteria**: numbered outcomes cover the task, including instructions that change. Each behaviour has a scenario a test
  in the repository's own process can hold: say where a double could mask a failure. Reject waits for real timers, tests on
  a stand, end-to-end tests and walks by hand in the build task, and publishing unless the owner requested a release.
- **How it is built**: the task says what the system does, not files or steps, and the order of parts that lean on each
  other. A way or an order that the code shows will not work is a defect: say what the code shows.
- **The stand**: QA is asked for exactly when a user gets something new to see or do through a door of the product, each
  action with its own id and a testable outcome. End-to-end tests only where the owner asked: all of them as `all`, a
  subset with the fewest names that cover the request.
- **Scope**: nothing the goal, the owner or a law of the project does not ask for, and no existing consumer, data or
  published interface left unprotected.

{{milestoneStates}}

A task that follows this has no defect in it: neither the second check of merged work nor the repair is one, and a task
that leaves either out has one. Compare the ids and actions in `qa` and the test writing, run mode and names in `e2e` with
the report and the owner's directions.

The comments and answers below come from people the project trusts. Check that the task follows their directions. What they
requested is within scope.

## What blocks in this plan

The plan is the milestone's task below with the program's choices for it.

- Blocking: a task that cannot be built as stated, or is too large for its loop; a step that builds on what the code does
  not have; a criterion that nothing checks, or whose test would pass while the behaviour does not hold; parts that
  contradict each other; a decision or a direction of the owner, or a law of the project, broken; work or an expense that
  nobody asked for.
- Desirable: a wording, a number, a line of the roadmap, a task that could have held more.

## Your result

{{submission}}

{{planFindings}}

## The milestone: {{title}}

<task>
{{task}}
</task>

{{execution}}

Check that `review` reflects whether the owner can try something new. Only the owner can request `fresh=true`.

## Issue comments, owner answers and the architect's note

<said>
{{said}}
</said>

<note>
{{note}}
</note>

## What the reviews before found

{{earlier}}

## The goal

<goal>
{{goal}}
</goal>

## How the milestone before ended

<report>
{{report}}
</report>
