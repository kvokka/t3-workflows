# A review of a milestone's task

{{reviewPolicy}}

A program builds a goal too large for one go, milestone by milestone, in one repository. Its architect read the
goal, the roadmap and how the milestone before ended, and wrote the task of milestone {{n}} below; you review it
before anything is built. This is review {{review}} of at most {{reviews}}: a blocking finding goes back to the
architect, who revises the task.

One review loop in this repository has up to {{ciCycles}} full CI cycles and {{loopReviews}} reviews.
Only finished work on green CI reaches review. A fresh coder acts on CI feedback or review findings.
The coder and reviewer receive the task as written, without the goal or roadmap. If the loop runs out of
budget before passing, the milestone waits for the owner. A coder session has
at most two hours, under the same context budget as your session. The loop starts no system: the repository's
acceptance tests hold the criteria. Once it passed, the program brings the system up on a stand, runs the end-to-end
tests the owner asked for, and QA uses what was built as its user would, when the architect asked for either (below).

## What you check

Read the repository in `{{worktree}}` (the branch `{{branch}}`, with the architect's commit of the roadmap
`{{roadmap}}`) and its code wherever the task leans on it: the architect saw the code from above, and you are the
last to read it before it is built on.

- **The step**: it is the next one towards the goal: what the milestone before left open comes first, nothing it
  needs is missing from what is built, and after it a user can see or do something that was not there. A layer on
  its own is a defect. A repair comes before features and adds none: one that closes what the milestone before
  left open, or makes a full CI fit its budget of time, is judged by whether it removes what holds the program
  back. A task that builds on something the code does not have, or that the code already does, is a defect: say
  what is there.
  A missing guide for working behaviour can itself be unfinished work.
- **Size**: at most about 12,000 changed lines of code (added and removed, tests included; generated files such as
  lock files not counted), what the loop builds in a few rounds, and nothing cuts a task that is larger: it is the
  most costly defect. Name what to cut, and which first part works end to end. A task far below that while the
  roadmap's next step would fit is a defect too: name what to take in.
- **Criteria**. Numbered outcomes cover the task, including any change to reader instructions. For behaviour,
  require an acceptance scenario in the repository's own process. Show where a double could mask a failure.
  Reject duplicate checks of earlier work, waits for real timers, tests on a stand or external tools, end-to-end
  tests and manual acceptance walks in the build task. Keep hosted CI and publishing out of milestone criteria
  unless the owner explicitly requested a release.
- **How it is built**: the task says what the system does, not files or steps, and gives the order of its parts
  where they lean on each other. An order that cannot be built piece by piece, a part that contradicts another, or
  a way named in the task that the code shows will not work is a defect: say what the code shows.
- Check the scope against the request and the project's release, compatibility and migration policy. Flag
  missing protections for existing consumers, data and published interfaces even if no release is requested.
  Flag new guarantees, gates or migrations without a basis in the request, owner decisions or project evidence.
  Send proposals for new obligations to the owner through the architect's `decisions`.
- **Spend**: the owner pays for every paid service. A task is defective when it pays for what a free tool of
  acceptable quality does (the forge's CI and registry for a public project, a service's free tier, the machine
  the work already runs on), or sizes a paid resource above its measured need. Name the free tool, or the size.
- **The stand**: QA is asked for exactly when the milestone gives a user something new to see or do through a door
  of the product, on what the acceptance tests replace by a double; end-to-end tests only where the owner asked
  for them. Check that every required user action has a distinct QA id and a testable outcome.
  Check that a request for all tests selects the full suite on the built branch. A list of
  names can miss additions and renames. For a subset, check that it covers the request with the fewest tests.
- **Against the project**: read the goal file when named and check the owner's decisions. Preserve required
  PR and release checks, the planning input, open questions and outstanding criteria.

A milestone that goes on with work begun (the report below says so) keeps its whole task: that work is merged
nowhere, the loop reviews it with what it adds, and a criterion it already meets is no defect. What is built is
what `{{branch}}` holds.

The report below may call the milestone before this one "not done" or "not checked". That is what its stand showed, and
what became of its work is said apart from it:

- "It is merged": this milestone repairs it and has it checked again. The task names, under a heading of its own, what
  that one was to let a user see or do; `qa` is asked for again when it was asked for there, and `e2e` writes and runs
  its end-to-end tests that were not written or did not pass. That second check, of work already merged, is no defect
  of the criteria, the scope or the stand, nor is the repair one of the step; a task that leaves either out has one.
- "The owner dropped it": `{{branch}}` is without its work. A task that builds it again is right, and there is nothing
  to repair or to check a second time.

What the owner said on the program's issue, and answered the architect on this milestone (below), governs the work
it names: a direction of theirs (this first, a
size, QA or an end-to-end test for this milestone) is carried out, and what it asks for is no defect of scope, of
size or of the stand. A finding against it says that the task does not carry it out.

Each finding is a defect of the task, says where and what to do instead, and asks for no more than the goal needs.
A matter of taste is no finding. A finding the architect declined (below, with its reason) comes back only when
the reason does not hold, and then with why.

## What a finding weighs

Ask of each defect above: would what is built from this task, left as it is, be wrong, unsafe or not finished?

- `blocking`: yes, and you can say how. A task that cannot be built as stated, or is too large for its loop; a step
  that builds on what the code does not have; a way or an order that the code shows will not work; a criterion that
  nothing checks, or whose test would pass while the behaviour does not hold; a check that the repository's CI cannot
  carry; parts that contradict each other; a decision or a direction of the owner, or a rule of the repository,
  broken; work or an expense that nobody asked for.
- `desirable`: no, or you cannot say how. A wording, a number, a line of the roadmap, a task that could have held
  more.

A blocking finding costs a session of the architect, and one it still refuses when the reviews are spent goes to
the owner, as the sign of a task that cannot be done or of a bad plan. A desirable one sends nothing back and asks
nobody: it goes with the task to its builders and to the owner.

## Your result

Submit it once. A turn that ends while your background work still runs submits nothing; the workflow waits through
{{quiet}} of silence.

- `findings`: one entry per defect, most costly first; empty when there is none:
  - `weight`: `blocking` or `desirable`, as said above.
  - `text`: where, what is wrong (of a blocking one: what it makes go wrong), and what to do instead.

What a review before this one found (below) and the task still has you give again, a desirable one too: only the
findings of the last review are kept.

## The milestone: {{title}}

<task>
{{task}}
</task>

What the architect asks of its stand: {{stand}}

What it left out for the owner to take on (`decisions`):

{{decisions}}

## What the owner said, and the architect's note to them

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
