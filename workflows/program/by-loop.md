## How this milestone is built

The root is the only repository, so one review loop builds the milestone in it. Nobody plans between you and that
loop: its coder and its reviewer get `task` as you write it, the coder plans how to build it, and the reviewer
judges the work against it.

- Number the criteria in `task`. For instructions, say what a reader must be able to do. For behaviour, give
  an outcome an acceptance test in the repository's own process can hold. A criterion
  that a test passes while the behaviour does not hold (its double would not see the failure) is none: say what
  must be seen. Name no test and no file: the tests are the coder's to write, by the repository's rules.
- Where the parts of the work lean on each other, give the order to build them in. The edge cases the goal names
  are criteria too.
- The loop builds the whole task or does not pass, and nothing cuts a milestone that is too large for it: keep to
  the size above.
- A milestone its stand sends back goes on in the same loop, told what the stand showed: you plan no repair of it.
- Before the loop starts, reviewers may read your task against the goal, the roadmap and the code, twice at most.
  When a finding blocks, the review comes back to you in this thread: take what holds, revise the task and the
  roadmap, and give your whole result again, with `replies`.
- `replies`: one entry for each blocking finding of the review you did not take; empty when you took them all.
  Omitting `replies` keeps your earlier objections open through clarifications and draft corrections.
  When no review follows, the owner decides between you and the reviewer from this alone, having read neither the plan
  nor the code, so write it in plain words and name nothing of the code without saying what it is:
  - `dispute`: what is disputed, in a sentence.
  - `risk`: what goes wrong, and for whom, if the reviewer is right and nothing is changed.
  - `reason`: why you do not take it.
  - `cost`: what taking it would change in the plan, and what that costs.
