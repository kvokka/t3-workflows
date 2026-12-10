{{title}}

Milestone {{n}} of a program: a goal too large for one go, built milestone by milestone in this repository. This
loop builds the whole milestone. Its architect wrote the task below from the goal and the roadmap, which you have
not read, and saw the code only from above: how to build it is yours to plan.

- What the milestone must do is held by acceptance tests in this repository's own process, which the full CI runs:
  each criterion of the task by a test that fails when the behaviour breaks.
- The system is not started here, and no end-to-end test is written or run: once this loop passed, the program
  brings the system up on a stand, runs there the end-to-end tests the owner asked for, and QA uses what was built
  as its user would. You may say in your report that a change deserves an end-to-end test, and why nothing cheaper
  shows it.
- What the milestone changes in how the product works is described in this repository's own documents, by its
  rules of documentation.
- The branch is the milestone's: commit there, and push nothing. The program takes it into its own branch once the
  milestone passed.

## The task

{{task}}
