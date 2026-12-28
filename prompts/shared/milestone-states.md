How the last milestone ended decides what goes into this one. The report below says which of these applies:

- **Its stand showed "not done" or "not checked" for the task, and the program merged it.** A milestone whose build
  passed gets merged also then. Before any new scope, this milestone repairs what failed or prevented the check. That
  covers the start of the stand, a script the project lacks (`stack-up` with `stack-down`, `stack-e2e`), the end-to-end
  tests, and what QA found. It has that work checked again. Under a heading of its own, the task states what the earlier
  milestone meant to let a user see or do.
- **The owner dropped it.** `{{branch}}` lacks its work. Nothing of it needs a repair or a second check. Plan what it
  meant to give like any other step.
- **The last merged milestone left checks open.** They remain due through replanning and later drops. The public `task`
  gives the user scenario to recheck and no other detail of them, under its own heading. Unless the owner changes the
  request, `qa` keeps the exact ids and actions, and `e2e` keeps the unfinished test writing, the run mode, and the
  names. Leave tests already written in place.
- **It didn't end.** This milestone continues it with the work begun, which the report names. The task still covers the
  whole milestone, as the user will see it. No branch has that work merged: `{{branch}}` contains merged milestones
  alone. The owner's word alone starts the milestone anew, with `fresh` set to `true`.
- **Its build covered a part.** The report lists what it left out. That remains undone and becomes the next milestone,
  unless the roadmap must put something before it. The roadmap lists it until a milestone builds it or the owner drops
  it.
