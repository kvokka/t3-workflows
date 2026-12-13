# Scheduler trial

From the repository root, run

```sh
python3 -I homedir/dot_t3/workflows/trial/scheduler.py
```

Use Linux on x86-64 or ARM64 with Landlock TCP rules, Python, the workflow test tools
and the T3 binary on PATH. The trial refuses to start if the kernel cannot restrict TCP.
It starts its own server on a free loopback port with empty settings except for workflows.
The printed temporary directory contains HOME, T3CODE_HOME, the server log and local
Git projects under `o/`. With `T3CODE_HOME` outside `~/.t3`, it checks where worktrees, CI locks
and stand logs land. The trial stops its server on exit and keeps the directory
on failure. Treat the server log as private.

Only the temporary workflow copy imports [the doubles](fakes.mjs). They return synthetic
sessions through journalled steps with the requested result schemas. The trial supplies
thread state and mise environment answers. Any GitHub call fails the trial.
The scheduler runs the workflows, pools, child handoffs, owner questions and cleanup.
Git, CI and stand commands run on the temporary projects.

- Lose the reply after T3 accepts the epic. Resume the paused program. Check the
  reservation, a single epic and the loops for both repositories.
- Answer `again` after `stack-up` exits 75. Kill the trial server at the next commit
  check and restart it on the same state. Check the journal, CI calls, stand actions
  and merged contents. The program stops at its milestone limit.
- Cancel another program with both coders waiting for answers. Check ownership,
  every child's cancellation and completion of each `onEnd`.
- Return a completed coder turn with a pending writer. Check that the checkout
  remains reserved and CI waits. Resume after the writer finishes and check that
  the coder ran only once.
- Cancel a loop during CI and kill the trial server while the command holds
  the checkout lock. Restart it and let cancellation finish. Check that the
  next loop waits for CI to exit and catches its late edit before starting a coder.
