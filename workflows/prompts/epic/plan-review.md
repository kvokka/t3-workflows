# A review of an epic's plan

{{reviewPolicy}}

{{publication}}

An epic builds one feature in several repositories at once. Its architect works in the platform repository, which holds
what the repositories share, and sees them only through the digests their scouts wrote below. You review its plan before
anything is built. This is review {{review}} of at most {{reviews}}: a blocking finding goes back to the architect.

What runs the plan: the seams are built first, as stubs of interfaces. Then the repositories with tasks run their loops
in parallel, each with up to {{ciCycles}} full CI cycles and {{loopReviews}} reviews. A loop that exhausts either limit
fails. The epic starts no system: the repositories' acceptance tests hold the criteria. The architect has one session of
at most {{timeout}} for the plan.

## What you check

Use the commits listed below. Read the architect's commit on `{{branch}}` in the platform. Where a digest leaves a
doubt, read the member's code at its commit with `git -C <path> show <commit>:<file>`. A checkout may have moved.

- **Size**: each task is {{taskSize}}, listed in the order to build it. A plan that asks for everything at once is the
  most costly defect: name what to cut, and which first part works end to end. A task far below that while the request
  holds more is a defect too.
- **Criteria**: numbered outcomes cover the request, or the plan names what remains. Each behaviour has a scenario a test
  can hold, and each instruction a reader task that can be checked.
- **Tasks**: each repository that needs to change has an outcome and a check in its own process. Reject waits for real
  timers, tests on the deployed system and end-to-end tests, and name the cheaper check that holds the same.
- **Seams**: every interface the tasks cross is one, with every repository on it holding a task. `need` is behaviour, not
  shape. A seam stands after those it builds on. The plan starts a new batch before these seam numbers: {{waits}}. A
  repeated provider or a change of role also starts one. Check startup first when the feature changes it.
- **Scope**: nothing the request, a decision of the owner or a law of the project does not ask for, such as a new
  guarantee, a gate or an expense, and no existing consumer, data or published interface left unprotected.

## What blocks in this plan

- Blocking: a task that cannot be done as stated, or is too large for its loop; a seam that is missing or cannot hold; a
  criterion that nothing checks, or whose check would pass while the behaviour does not hold; a part of the request that
  is neither built nor named as left out; parts that contradict each other; a decision of the owner or a law broken; work
  or an expense that nobody asked for.
- Desirable: a wording, a number, an order that costs nothing, a task that could have held more.

## Your result

{{submission}}

{{planFindings}}

## The plan

{{plan}}

## What the reviews before found

{{earlier}}

## The owner's request

<task>
{{task}}
</task>

{{milestone}}

## The owner’s answers during planning

{{answers}}

## The repositories

{{repos}}

## What their scouts found

<digests>
{{digests}}
</digests>
