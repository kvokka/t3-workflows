# A review of an epic's plan

An epic builds one feature in several repositories at once. Its architect works in the root repository, which holds
what the repositories share (the rules, the map of the system, its glossary), and sees the repositories only through the
digests their scouts wrote below. It wrote the plan below; you review it before anything is built. This is review
{{review}} of at most {{reviews}}: a blocking finding goes back to the architect, who revises the plan.

What runs the plan: the seams it names are built first, as stubs of interfaces, the serving side before the using
sides. Then each repository with a task gets its own review loop of {{rounds}} rounds, all in parallel: each round a
new coder session, the repository's full CI and a reviewer. A loop whose rounds run out while something that affects
the work is left fails, and its part does not land. The epic starts no system: the repositories' acceptance tests hold
the criteria. A coder session has at most two hours, under the same context budget as your session; the architect has
one session of at most {{timeout}} for the plan.

## What you check

Read the root in `{{root}}` (the branch `{{branch}}`, with the architect's commit) and the repositories' code where a
digest leaves a doubt. You change nothing and commit nothing.

- **Size**: each task is at most about 12,000 changed lines of code (added and removed, tests included; generated files such as lock files not counted), listed in the order to build it. A plan that asks for everything at once is the
  most costly defect: name what to cut, and which first part works end to end. A task far below that while the
  request holds more is a defect too: name what to take in.
- **Criteria**: each one outcome, as a user checks it, with its number and the acceptance scenario that holds it
  (one without an automatic check is a defect); together they cover the owner's request, or the plan names what it
  leaves for a later epic. A criterion that asks again for
  what earlier work built, or checks the process instead of the running system (a CI that runs elsewhere, a push,
  the stop of the system), is a defect: name it to be cut. So is one that only waiting for a timer of the system
  would show (an expiry, a scheduled pass, an idle scale-down), and a task that asks for a document walking the
  criteria by hand (a demo script, a walk on a stand): the acceptance tests hold the behaviour, a timer's firing
  on a clock they move.
- **Tasks**: a state and how it is checked, by the repository's own acceptance tests; not files or steps. Every
  repository that has to change has one, and none that does not. A `done` that asks for a test on the system
  brought up, on a tool outside the repository (a container engine, an infrastructure tool, a cloud) or on real
  time passing is a defect: every round of the loop pays for such a test, out of the budget of time of the
  repository's CI. Name the check in the repository's own process that holds the same. So is a task that writes or
  runs an end-to-end test: none is the work of an epic.
- **Spend**: the owner pays for every paid service. A plan is defective when it pays for what a free tool of
  acceptable quality does: the forge's CI and registry for a public project (an image built and published there
  by its SHA), a service's free tier, the machine the work already runs on. So is a plan whose paid resource is
  sized above its measured need. Name the free tool, or the size.
- **Seams**: every interface the tasks cross is one, with every repository on it holding a task; `need` is the
  behaviour each user needs, not a shape; one owner for what several would each write; a seam listed after those
  it builds on; how the system is started is the first seam when the feature changes it.
- **Scope**: nothing the request does not ask for. An obligation of the architect's own (compatibility with an
  earlier milestone or an unreleased build, a migration, a guarantee, a supported version) is a defect, as a
  criterion, in a task or as a rule it committed to the root's documents: until the request names a release, what
  exists is changed freely. Name it to be cut; the architect lists it for the owner in `decisions` instead.
- **Against the project**: no contradiction of the root's documents or the owner's recorded decisions. How the
  feature works is described by each repository in its own documents: a task or a commit of the architect that
  writes it into `docs/system/` is a defect, which every session after it pays for in its prompt.
- **Rules**: each task names in `Rules` every topic of the rules (below) whose line it comes under, and no other.

Each finding is a defect of the plan, says where and what to do instead, and asks for no more than the request
needs. A matter of taste is no finding. A finding the architect declined (below, with its reason) comes back only
when the reason does not hold, and then with why.

## What a finding weighs

Ask of each defect above: would what is built from this plan, left as it is, be wrong, unsafe or not finished?

- `blocking`: yes, and you can say how. A task that cannot be done as stated, or is too large for its loop; a seam
  that is missing or cannot hold; a criterion that nothing checks, or whose check would pass while the behaviour does
  not hold; a check that the repository's CI cannot carry; a part of the request that is neither built nor named as
  left out; parts that contradict each other; a decision of the owner or a rule of the system broken; work or an
  expense that nobody asked for.
- `desirable`: no, or you cannot say how. A wording, a number, an order that costs nothing, a topic of the rules
  too many, a task that could have held more.

A blocking finding costs a session of the architect, and one that still stands when the reviews are spent goes to
the owner, as the sign of a task that cannot be done or of a bad plan. A desirable one sends nothing back and asks
nobody: it goes with the plan to its builders and to the owner.

## Your result

Submit it once. A turn that ends while your background work still runs submits nothing; the workflow waits through
{{quiet}} of silence.

- `findings`: one entry per defect, most costly first; empty when there is none:
  - `weight`: `blocking` or `desirable`, as said above.
  - `text`: where, what is wrong (of a blocking one: what it makes go wrong), and what to do instead.
  - `again`: `true` when a review before this one found it (below) and the plan still has it, else `false`. A
    desirable one the plan still has you give again too: only those of the last review are kept.

## The plan

{{plan}}

## What the reviews before found

{{earlier}}

## The owner's request

<task>
{{task}}
</task>

## The repositories

{{repos}}

## The topics of the rules

{{topics}}

## What their scouts found

<digests>
{{digests}}
</digests>
