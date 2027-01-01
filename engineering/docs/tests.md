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
system must supply `git`, `flock`, `timeout`, `tail`, and `xargs` with `-0`.

The setup leaves the Git hooks to you. If Git has no `core.hooksPath`, run `mise exec -- hk install` once.
Then [hk](https://hk.jdx.dev) runs those of [hk.pkl](../../hk.pkl) on each commit. A machine with the
[global hooks](https://github.com/kvokka/dotfiles#git-hooks) adds them. GitHub Actions runs both sets on a pull request.

To run every check, use `mise run check`. It stops at `CI_BUDGET_SECONDS`, [600 seconds](decisions.md#time-for-the-checks) unless your
environment sets another value. It reports all failures together. On a pull request, GitHub Actions splits the checks between the hooks and documentation jobs and the project job that runs `suite`. For the task behind each check,
see [tasks.toml](../../tasks.toml).

To see what your branch changes in the decisions of the owner and in the documents, run
`mise exec -- report-laws --base origin/main`. GitHub Actions posts the same report as a comment on the pull request.

## Run the tests

| Task | Command |
| --- | --- |
| Run all tests | `mise run test` |
| Run one file | `mise run test tests/settings/file.test.mjs` |
| Run one area | `mise run test 'tests/runs/*.test.mjs'` |
| Repeat an order | `mise run test --seed 42 'tests/runs/*.test.mjs'` |
| Run the tests with this in their name | `mise run test --name '<part of the name>' <file>` |

Each run shuffles the tests and prints its seed. After a failure it also prints the command that repeats the order.
Repeat it with the same files, since the seed fixes the order for that selection.

A test must finish within `TEST_BUDGET_SECONDS`, 20 seconds by default. Make a slow test faster. The budgets
belong to the owner.

`tests/run.mjs` starts the test runner of Bun and reads its report. It prints the counts, and for each file with a failure everything that Bun and its
tests said. It also fails the run for a skipped test and for a `test.todo`. A file has to run a test and to end after its last one.
The run also fails for a test that takes longer than its budget.

## Find the place for a test

The folders in `tests/` follow the [modules](architecture.md#modules). `tests/bin/` covers the command-line tools. The
first comment of each file says what it covers. Extend that file before you add another one, and keep each file within
500 lines.

## Write a test

1. Write one `test()` for one scenario. Its name states the behaviour in a plain sentence, such as `a green CI on the
   same commit counts once`.
2. Create everything the scenario needs inside the test or in `beforeEach`. It must pass alone and in any order.
3. Import `tests/support/` first. It gives each test file an empty home without your T3 data and settings. Then load
   the workflow code with `await import(…)`, because a module reads T3's globals when it loads.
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
| `github.mjs` | Plays GitHub behind `gh`: issues, comments, pull requests, trusted users, and the account of the server |
| `issues.mjs` | Makes issues of programs and epics, of a run or of somebody else |
| `texts.mjs` | Prepares issues and pull requests whose texts a run writes while people edit them |
| `comments.mjs` | Says that epics started on an issue, where replies and requests get lost and others copy, edit, and delete comments |
| `review-loop.mjs` | Runs a whole loop with scripted coders, reviewers, and CI results |
| `catalogs.mjs` | What the provider instances of the played T3 offer |
| `node-runner.mjs` | Prints what the test runner of Node reports, for a project whose CI uses that |
| `hints.mjs` | Prepares projects and runs that offer, confirm, and withdraw hints |
| `commands.mjs` | Delivers a comment to `github-comment` and records what the command did |
| `stand.mjs` | Prepares a program's milestone with stack scripts and QA |
| `program.mjs` | Runs a program of one repository up to its first merged milestone |
| `seams.mjs` | Runs an epic whose repositories share interfaces |
| `person.mjs` | Takes one run through all its steps. A person changes the checkout before each of them (`disturbEach`), or the server stops after each (`stopEach`) |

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

Measured on 2026-12-26, and on 2026-12-27 for the last row, with T3 Code 0.1.17 on nine ARM64 cores. Each row stands for `mise run check` in a fresh clone. Another
program on the machine kept about five cores busy all the time, except for the rows of `9ca4676` and `56690f0`. The busy processes came on top of it:

| Commit | Busy processes | Runs | Longest preparation | Longest scenario | Whole trial | Whole check |
| --- | --- | --- | --- | --- | --- | --- |
| `a4a13f0` | 4 | 1 | 4.3 seconds | `merged_milestone` ran out of time | 152 seconds | 300 seconds, failed |
| `ad5317f` | None | 2 | 3.3 seconds | 9.1 seconds | 72 and 86 seconds | 172 and 180 seconds |
| `dab084d` | None | 1 | 2.4 seconds | 6.9 seconds | 68 seconds | 177 seconds |
| `ad5317f` | 4 | 3 | 4.9 seconds | 16.1 seconds | 137 to 148 seconds | 272 to 280 seconds |
| `ad5317f` | 9 | 1 | 6.6 seconds | 16.5 seconds | Ran out of time in the last scenario | 300 seconds, failed |
| `9ca4676` | None | 2 | 1.4 seconds | 3.9 seconds | 25 and 27 seconds | 64 and 78 seconds |
| `d4467d1` | None | 2 | 1.8 seconds | 4.5 seconds | 29 and 30 seconds | 101 and 103 seconds |
| `56690f0` | None | 2 | 1.6 seconds | 5.6 seconds | 32 and 33 seconds | 132 and 132 seconds |

Between the first two commits, the tests and the workflows came to start fewer processes. In the trial, the runs no longer start the
command line of T3 to ask for each other. On a runner of GitHub, the whole check went from 180 to 130 seconds. Between `2e69eb1` and `9ca4676`,
with 941 to 1,037 tests, it took 170 to 237 seconds. From there to `d4467d1`, with up to 1,121 tests, it took 204 to 288.
From there to `56690f0`, with up to 1,642 tests, it took 142 to 404.

A process costs more than its own time. T3 starts it from its main thread, which waits until the new one runs. In a
profile of `merged_milestone`, this took two fifths of the time that the thread worked. To take one, set
`NODE_OPTIONS=--cpu-prof` for the server. Measure again after an update of T3.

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
| `show.py` | The answer that runs get when they ask `t3 workflow show` for each other. It comes from the journal, and `unknown_setting` compares it with that of the real command |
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
   T3CODE_WORKFLOWS="$PWD" T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=false \
     t3 serve --host 127.0.0.1 --no-browser
   ```

   T3 chooses a free port and writes the address to `userdata/server-runtime.json` in the data directory. For a fixed
   port, add `--port` with a number from 1. T3 refuses 0. The second variable keeps T3 from adding the checkout as a
   project.

The server takes over an edit of a workflow while it runs. See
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

### Check agent sessions

After a change to session startup, test each client on this separate server. Use the same disposable checkout
for a coder and a utility session. Check the files and the [submitted results](changing.md#check-the-result).
Continue each thread with the other preset's header. Its original permissions must hold.

On an [instance that requires a preset](../../docs/clients.md#require-a-preset), try a missing header and an
unknown preset. Check that the refusal blocks dependent steps, even if the client returns text.

### Test a restart

1. Stop the server in the middle of a run.
2. Start it again with the same `T3CODE_HOME`.
3. Open the run with `t3 workflow show <run>`. Finished steps keep their results, and the run goes on.

### Clean up

1. Cancel unfinished runs with `t3 workflow cancel <run> --reason "Trial ended"`.
2. Press Ctrl+C in the server's terminal.
3. Delete the data directory. It contains the threads, logs, and worktrees of the trial.
