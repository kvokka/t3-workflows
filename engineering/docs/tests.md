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
4. Create repositories with `sandbox()`. Remove them with its `cleanup()`.
5. Check the effect in Git, in the store, or on the played GitHub. For a refusal, check that nothing changed.
6. Break the guarantee in a temporary edit and see the test fail. Restore the code.

Use invented data such as `o/shop`. Never skip a test for a missing option or program.

## Use the doubles

| File in `tests/support/` | Purpose |
| --- | --- |
| `runtime.mjs` | Plays T3's globals and the outside programs. It uses the real `Schema` of Effect, the release T3 runs on |
| `repos.mjs` | Makes a temporary home with Git repositories, their CI script, and a map of repositories |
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
the temporary folder. The tests clear T3's data directory, tokens, and personal settings from their environment.

When a double differs from T3 or GitHub, correct the double and the code that relied on it.

## Run the scheduler trial

The played T3 can't show how the real scheduler queues, pauses, and recovers runs. The trial installs the workflows into
a real T3 server and plays the agents and GitHub. It runs without an account and free of charge.

```sh
mise run trial
```

Run it on Linux with an x86-64 or ARM64 processor. The kernel must support Landlock rules for TCP, which came with Linux
6.7. The trial stops at once on another system.

It uses a temporary home, data directory, and port. The kernel refuses its TCP connections to any other port, so a
mistake can't touch another T3 server. At the end it stops the processes it started. A passed trial also deletes its
folder. After a failure, read `server.log` in the folder from the line `Trial <folder>`, then delete the folder.

`tests/trial/scheduler.py` has one function per scenario with a sentence about what it proves. Add a scenario when a
guarantee depends on T3's journal, pools, or restarts. Play the sessions in `tests/trial/fakes.mjs`.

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
