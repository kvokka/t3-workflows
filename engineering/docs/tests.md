---
type: Guide
title: Test the workflows
description: Run the tests, write one that passes in any order, use T3's real scheduler, and try real sessions on a separate server.
tags: [tests, scheduler, development]
---

# Test the workflows

The project proves a workflow in three ways. Start with the cheapest one that can show the defect.

| Way | T3 | Agents and GitHub | Use it for |
| --- | --- | --- | --- |
| [Tests](#run-the-tests) | Played in the test process | Played | Rules, schemas, prompts, Git, project scripts, and replayed steps |
| [Scheduler trial](#run-the-scheduler-trial) | A real server with its own data | Played | Restarts, pools, child runs, questions, cancellation, and commands |
| [Real sessions](#try-real-sessions) | A real server with its own data | Real | The effect of a prompt or a model on a small task |

## Set up a checkout

Install [mise](https://mise.jdx.dev/) and run this command in the checkout.

```sh
mise run setup
```

It installs the packages of the checks and of the workflows. The pinned tools, T3 included, come from `mise.toml`. The
system must supply `git`, `flock`, `timeout`, and `tail`.

To run every check, use `mise run check`. It stops at `CI_BUDGET_SECONDS`, 300 seconds unless your environment sets
another value. It reports all failures together. GitHub Actions runs the same command. For the task behind each check,
see [tasks.toml](../../tasks.toml).

## Run the tests

| Task | Command |
| --- | --- |
| Run all tests | `mise run test` |
| Run one file | `mise run test tests/settings/file.test.mjs` |
| Run one area | `mise run test 'tests/runs/*.test.mjs'` |
| Repeat an order | `mise run test --seed 42 'tests/runs/*.test.mjs'` |
| Run one test by its name | `mise exec -- node --test --test-name-pattern='<part of the name>' <file>` |

Each run shuffles the tests and prints its seed. After a failure it also prints the command that repeats the order.
Repeat it with the same files, since the seed fixes the order for that selection.

A test must finish within `TEST_BUDGET_SECONDS`, 20 seconds by default. Make a slow test faster. The budgets
belong to the owner.

A run prints the failures, their captured output, and the counts. In a terminal you get the report of Node.
In a log, `tests/reporter.mjs` prints a short one and also fails the run for a skipped test.

## Find the place for a test

The folders in `tests/` follow the [modules](architecture.md#modules). `tests/bin/` covers the command-line tools. The
first comment of each file says what it covers. Extend that file before you add another one, and keep each file within
500 lines.

## Write a test

1. Write one `test()` for one scenario. Its name states the behaviour in a plain sentence, such as `a green CI on the
   same commit counts once`.
2. Create everything the scenario needs inside the test or in `beforeEach`. It must pass alone and in any order.
3. Import `tests/support/` first. Then load the workflow code with `await import(…)`, because a module reads T3's
   globals when it loads.
4. Create repositories with `sandbox()`. Remove them with its `cleanup()`. Make the ones that the scenario needs and no
   others, since most of a test's time goes to processes of Git.
5. Check the effect in Git, in the store, or on the played GitHub. For a refusal, check that nothing changed.
6. Break the guarantee in a temporary edit and see the test fail. Restore the code.

Use invented data such as `o/shop`. Never skip a test for a missing option or program.

## Use the doubles

| File in `tests/support/` | Purpose |
| --- | --- |
| `runtime.mjs` | Plays T3's globals and the outside programs. It uses the real `Schema` of Effect, the release T3 runs on |
| `repos.mjs` | Makes a temporary home with Git repositories, their CI script, and a map of repositories. `waitsFor` shows that an action waits for the lock of a repository's worktrees |
| `records.mjs` | Records and signs what runs wrote on the played GitHub, their settings, and which run started another one. It can also lose the store or the key |
| `github.mjs` | Plays GitHub behind `gh`: issues, comments, pull requests, and trusted users |
| `review-loop.mjs` | Runs a whole loop with scripted coders, reviewers, and CI results |
| `hints.mjs` | Prepares projects and runs that offer, confirm, and withdraw hints |
| `commands.mjs` | Delivers a comment to `github-comment` and records what the command did |
| `stand.mjs` | Prepares a program's milestone with stack scripts and QA |

These parts of `runtime.mjs` help in most tests:

| Name | Use |
| --- | --- |
| `replay()` | Run a body again over its stored steps, as T3 does after a restart |
| `records` | Read, seed, or damage the store |
| `commands` | Give the answers of `gh`, `t3`, and other programs. `on` plays a call for one scenario |
| `refused()` | Answer a call with a failure |
| `fakeAgent()`, `fakeStart()`, `fakeStep()` | Play sessions, child runs, and steps |

The doubles refuse what the real service refuses. An unknown field in an agent's result fails, and so does one in the
store. A call to a program without an answer fails the test. Git, `tail`, and locked project commands run for real in
the temporary folder. The tests clear T3's data directory, tokens, and personal settings from their environment. A
[Git command for worktrees](architecture.md#worktrees-of-one-repository) without its lock fails the test.

When a double differs from T3 or GitHub, correct the double and the code that relied on it.

## Run the scheduler trial

The played T3 can't show how the real scheduler queues, pauses, and recovers runs. The trial installs the workflows into
real T3 servers and plays the agents and GitHub. It runs without an account and free of charge.

| Task | Command |
| --- | --- |
| Run all scenarios | `mise run trial` |
| Run some of them | `mise run trial after_restart lost_reply` |
| Repeat an order | `mise run trial --seed 42` |
| Run four scenarios in parallel | `mise run trial --at-once 4` |

Run it on Linux with an x86-64 or ARM64 processor. The kernel must support Landlock rules for TCP, which came with Linux
6.7. The trial stops at once on another system. The system has to supply `git`, `flock`, and `ssh-keygen` in `/usr/bin`,
and `/bin/bash`.

Each scenario has its own process, temporary home, projects, and T3 server. The trial prints the seed of its random
order. The kernel refuses their TCP connections to ports outside the range it gives out, so a mistake can't touch another
T3 server.

By default one scenario runs at a time for every four processors. A second one starts once six processors have nothing to
do, three for each of the two. When other work holds them, two scenarios would take each other's time.
With `--at-once` the trial keeps to your number.

In `mise run check`, the trial waits for the other checks. Beside them, its longest scenarios ran out of time.

### Limits of a scenario

`TEST_BUDGET_SECONDS` limits a scenario from its entry to the end of its clean-up. One deadline interrupts whatever the
scenario waits for. The work gets 85% of the time. The rest covers the report of a failure and the clean-up.

Before the entry, the trial prepares the projects and the T3 server. This has a limit of its own, half of
`TEST_BUDGET_SECONDS`. With the start inside the budget, the longest scenarios ran out of time on a busy machine. When a
scenario kills its server, the second start counts in full.

Before all scenarios, the trial starts one T3 server and stops it again. It keeps the compiled code and the migrated
database of that server for the others. A first start without them takes a third more processor time. This step has the
limit of a scenario. After a failure here, the trial ends.

Measured on 2026-12-25 with T3 Code 0.1.17 on nine ARM64 cores, `mise run trial --seed 2008277349` on the workflows of
commit `26b9197`:

| Other work on the machine | Longest preparation | Longest scenario | Whole trial |
| --- | --- | --- | --- |
| Little | 2.3 seconds | 7.7 seconds | 37 seconds |
| 18 busy processes | 3.7 seconds | 13.9 seconds | 109 seconds |
| 36 busy processes, in `mise run check` | 3.9 seconds | 12.5 seconds | 119 seconds |

The other work ran in a control group of its own, as a build in another container does. The kernel shares the processors
between such groups. Beside 18 busy processes in its own group, the trial ran out of time while it prepared.

In these runs a second scenario started once three processors had nothing to do. With six, the trial ran another six times
on the same machine and day, beside other builds:

| Load at the start | Longest scenario | Whole trial |
| --- | --- | --- |
| 19 to 42, in five trials | 8.1 to 14.9 seconds | 82 to 130 seconds |
| 55 | `merged_milestone` ran out of time | 105 seconds |

In the last one, the load reached 70 on the nine processors. T3's main thread worked for 3.8 seconds and waited 3.9. The
scenario had come to the last report of its program. Measure again after an update of T3.

### After a failure

The trial goes on with the other scenarios. For each failed one it prints the error, the end of the server's log, the
runs with their steps, a folder, and the command that repeats it.

1. Read the printed state. It also says for how long T3's main thread worked and waited for a processor. A scenario that ran
   out of time while the thread waited longer than it worked tells of a busy machine. Repeat it once the other work ends.
2. For more, open `server.log` and `output` in the folder.
3. Delete the folder. The trial deletes those of passed scenarios itself.

The trial stops every process it started, also after Ctrl+C. It finds them by a random mark in their environment, never
by name. The mark of a scenario matches as a whole, so `loop` leaves `loop_again` alone. A process that lost the mark ends with the trial and fails it.

It exits with 0 after a pass, 1 after a failure, and 2 for an unknown scenario or an unusable budget. After a signal it
exits with 128 plus the number of the signal.

### Add a scenario

Add one when a guarantee depends on T3's journal, pools, or restarts.

1. Write a function in `tests/trial/scenarios.py`. Its first sentence says what it proves.
2. Do everything it depends on inside it. It must pass alone and in any order.
3. Wait with `checkpoint`, `released`, or `reach` of `play.py`. Read the runs with `look`, `runs`, and `store`. They take
   everything from T3's journal, since each call of `t3` costs over half a second of processor time. A wait for one run
   looks at that run alone, so another one that goes on can't delay it.
4. Play new sessions in `fakes.mjs`.
5. Run it alone. Then run the whole trial ten times beside other work.

| File in `tests/trial/` | Purpose |
| --- | --- |
| `scenarios.py` | The scenarios |
| `play.py` | Their actions on T3 and GitHub, and their look at the runs in T3's journal. It also has the checks after each one and prints the state of a failure |
| `server.py` | The projects, settings, models, and T3 server in the home of a scenario, with the changes to the installed workflows. Also the start that all scenarios share |
| `fakes.mjs`, `gh.mjs`, `bin/` | The played sessions, the process that plays GitHub, and the programs on the `PATH` of the server |
| `scheduler.py`, `scene.py`, `limit.py`, `processes.py` | The order, the deadlines, the report, and the clean-up |

`tests/trial/scheduler.test.mjs` proves the last row and the waits of `play.py` with invented scenarios and without T3. It
belongs to `mise run test`.

## Try real sessions

Use a second T3 server with its own data. Leave the process and the files of the server you work in alone, and start a
trial elsewhere. Real sessions cost money, so prove the details with the tests and the trial first. Tested with T3 Code
0.1.17.

### Start the server

Run these commands in the checkout of this repository, where mise supplies `t3`.

1. Create the data directory and enable workflows.

   ```sh
   export T3CODE_HOME="$(mktemp -d)"
   mkdir -p "$T3CODE_HOME/userdata"
   echo '{"workflowsEnabled":true}' > "$T3CODE_HOME/userdata/settings.json"
   echo "$T3CODE_HOME"
   ```

2. Start the server with the workflows of this checkout.

   ```sh
   T3CODE_WORKFLOWS="$PWD/workflows" T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=false \
     t3 serve --host 127.0.0.1 --no-browser
   ```

   T3 chooses a free port and writes the address to `userdata/server-runtime.json` in the data directory. For a fixed
   port, add `--port` with a number from 1. T3 refuses 0. The second variable keeps T3 from adding the checkout as a
   project.

The server takes over an edit in `workflows/` while it runs. See
[versions and unfinished runs](changing.md#versions-and-unfinished-runs).

### Start a run

Use a private repository with a small invented project. [Connect a project](../../docs/connect.md) says what it must
provide.

1. In another terminal, set `T3CODE_HOME` to the directory from the first step. Each `t3` command needs it. Without it,
   the command goes to the server you work in.

   ```sh
   export T3CODE_HOME=<directory>
   ```

2. Add the checkout of the test repository.

   ```sh
   t3 project add <checkout>
   ```

   T3 prints `Added project` and its id.

3. Start a run. `--key` identifies it, so the same key never starts a second run. Choose cheap models in `roles` while
   you look for a fault. Use the defaults for the run that counts.

   ```sh
   t3 workflow start review-loop --key trial-1 \
     --input '{"project":"<checkout>","task":"Add a price list","roles":{"coder":{"model":"gpt-6.1-terra"}}}'
   ```

4. Follow the run with the id that T3 printed.

   ```sh
   t3 workflow show <run>
   ```

The sessions use the provider instances of this server. It starts with `claudeAgent` and `codex`, which use your
existing sign-in. To test another instance, copy its entry under `providerInstances` from the settings of your T3 server
and leave its secrets out. If the instance runs commands in a sandbox, check that it can open the test checkout.

### Test a restart

1. Stop the server in the middle of a run.
2. Start it again with the same `T3CODE_HOME`.
3. Open the run with `t3 workflow show <run>`. Finished steps keep their results, and the run goes on.

### Clean up

1. Cancel unfinished runs with `t3 workflow cancel <run> --reason "Trial ended"`.
2. Press Ctrl+C in the server's terminal.
3. Delete the data directory. It contains the threads, logs, and worktrees of the trial.
