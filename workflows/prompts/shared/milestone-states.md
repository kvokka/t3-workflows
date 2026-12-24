How the milestone before ended decides what this one holds. The report below says which of these applies:

- **Its stand showed the task "not done" or "not checked", and it is merged.** A milestone whose build passed is
  merged also then. Before any new scope this milestone repairs what failed or stood in the way: the start of the
  stand, a script the project lacks (`stack-up` with `stack-down`, `stack-e2e`), the end-to-end tests, what QA found.
  It has that work checked again: the task names, under a heading of its own, what that milestone was to let a
  user see or do.
- **The owner dropped it.** `{{branch}}` is without its work. There is nothing of it to repair or to check a second
  time, and what it was to give is planned like any other step.
- **Checks are outstanding from the last merged milestone.** They carry through replanning and later drops. The
  public `task` gives only the user scenario to recheck, under its own heading. `qa` keeps the exact ids and
  actions, and `e2e` the unfinished test writing, the run mode and the names, unless the owner changes the request.
  Tests already written stay in place.
- **It did not end.** It is this milestone, and it goes on with the work begun, which the report names. The task
  stays the whole milestone, as the user will see it. That work is merged nowhere: `{{branch}}` holds merged
  milestones only. Only the owner's word starts the milestone anew, with `fresh` set to `true`.
- **It was built in part.** The report names what was left out. That is not done: it is the next milestone, unless
  the roadmap must put something before it, and the roadmap lists it until it is built or the owner drops it.
