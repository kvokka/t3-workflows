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
