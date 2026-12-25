# A review of an epic's plan

{{reviewPolicy}}

{{publication}}

An epic builds one feature in two or more repositories at once. Its architect works in the platform repository, which
contains what the repositories share. The architect sees the others through the digests their scouts wrote below, and in
no other way. You review the plan before the first session builds from it. You write review {{review}} of at most
{{reviews}}. A blocking finding goes back to the architect.

The workflow builds the interfaces between repositories first, as stubs. The plan lists them as `seams`. Then the
repositories with tasks run their loops in parallel, each with up to {{ciCycles}} full CI cycles and {{loopReviews}}
reviews. A loop that exhausts either limit fails. The epic never starts the system: the repositories' acceptance tests
prove the criteria. The architect has one session of at most {{timeout}} for the plan.

## What you check

The plan below has every part, and the workflow builds from this text. The architect commits changes of the shared
documents on `{{branch}}` in the platform. Read them. A plan that changes none has no commit. Use the commits listed
below. Where a digest leaves a doubt, read the member's code at its commit with
`git -C <path> show <commit>:<file>`. A checkout may have moved.

- **Size**. Check this limit. {{taskSize}} The architect lists the parts of a task in the order to build them. A plan
  with everything at once costs more than any other defect. Say what to cut, and which first part works end to end. Also
  report a task far below that size while the request contains more.
- **Criteria**. Numbered outcomes cover the request, or the plan says what remains. Each behaviour has a scenario that a
  test can prove, and each instruction has a reader task that someone can check.
- **Tasks**. Each repository that needs to change has an outcome and a check in its own process. Reject waits for real
  timers, tests on the deployed system, and end-to-end tests. Give the cheaper check that proves the same.
- **Interfaces**. `seams` contains every interface the tasks cross, and every repository on it has a task. `need`
  describes behaviour and leaves the form open. An interface comes after those it builds on. The plan starts a new batch
  before these numbers: {{waits}}. A repeated provider or a change of role also starts one. Check startup first when the
  feature changes it.
- **Scope**. Everything in the plan follows from the request, a decision of the owner, or a law of the project. Look for
  a new guarantee, a gate, or an expense without such a source. The plan protects every existing consumer, all data, and
  each published interface.

## What blocks in this plan

- Blocking:
  - A task that nobody can do as stated, or that exceeds what its loop can build.
  - A missing interface, or one that can't work.
  - A criterion without a check, or one whose check would pass while the behaviour fails.
  - A part of the request that the plan neither builds nor lists as left out.
  - Parts that contradict each other.
  - A broken decision of the owner or a broken law.
  - A choice reserved for the owner that the plan doesn't leave undone.
  - Work or an expense that nobody asked for.
- Desirable: wording, numbers, and a harmless order. A task that could have contained more also belongs here.

## Your result

{{submission}}

{{planFindings}}

## The plan

{{plan}}

## Findings of the earlier reviews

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

## Digests of the scouts

<digests>
{{digests}}
</digests>
