---
type: Reference
title: Stand
description: Write the scripts that start, test and stop the system a program shows to QA and to you.
tags: [stand, scripts, qa, end-to-end tests]
---

# Stand

A stand runs the whole system from the worktrees of one milestone. When the plan of a milestone lists user
actions or end-to-end tests, the [program](program.md) starts a stand after the build passes. It also starts one
to show you a milestone before you decide about it. `review-loop` and `epic` never start a stand.

In the platform repository, add the following pair to the [mise tasks](connect.md#give-a-project-its-checks).
For a product with one repository, use that repository. Replace the paths with your scripts.

```toml
["stand:up"]
run = "./scripts/start.sh"

["stand:down"]
run = "./scripts/stop.sh"
```

In reports and file names, `stack-up` means `stand:up` and `stack-down` means `stand:down`.
Without mise, define both as actions in `t3.json` instead. If you keep actions for import into T3 Code, point
them to `mise run stand:up` and `mise run stand:down`. A partial pair or conflicting commands stop the run.

Use `t3.json` for a separate build request or a runner that accepts a selection of end-to-end tests.
Add the actions you need to `scripts`.

```json
{
  "scripts": [
    { "name": "stack-build", "command": "./scripts/stack-build.sh" },
    { "name": "stack-e2e", "command": "bun run test:e2e" }
  ]
}
```

| Script | Task | Without it |
| --- | --- | --- |
| `stack-up` | Start the system, print how to reach it and return | The milestone counts as not checked |
| `stack-down` | Remove everything `stack-up` created | A run refuses the file: `stack-up and stack-down must be defined together` |
| `stack-build` | Request images or packages from a build service | The stand starts without a request |
| `stack-e2e` | Run end-to-end tests on the running stand | A milestone with tests to run counts as not checked |

Leave `runOnWorktreeCreate` out of these scripts. The program takes them from the commit that the build left, so
the first milestone can write them. It stops the stand with the `stack-down` of the commit that started it.

```mermaid
sequenceDiagram
  participant P as Program
  participant S as Scripts
  P->>S: stack-build
  P->>S: stack-up
  S-->>P: addresses and credentials
  opt the plan names tests to run
    P->>S: stack-e2e
  end
  opt the plan lists user actions
    P->>P: a QA session uses the stand
  end
  P->>S: stack-down
```

## Variables

The scripts start in the program's worktree of the platform, on the branch of the milestone. `stack-down`
[runs elsewhere](#stop-the-stand). From the T3 server's own environment they get `PATH`, `HOME`, `USER`, `LOGNAME`,
`SHELL`, `LANG`, `LC_ALL`, `TZ`, `TMPDIR`, `DOCKER_HOST`, and `XDG_RUNTIME_DIR`. The program drops all others and adds
these:

| Variable | Value |
| --- | --- |
| `STAND_ID` | The ID of the epic that built the milestone, such as `4f0c9a1e`. If a review loop built it, `<program>-m<n>`, or `<program>-m<n>-2` in the second attempt |
| `STAND_REPO_PLATFORM` | The worktree of the platform repository |
| `STAND_REPO_<NAME>` | The worktree of each member. The name `web-app` gives `STAND_REPO_WEB_APP` |
| `STAND_STATE` | A private directory that `stack-up`, `stack-e2e` and `stack-down` share |
| `STAND_EVIDENCE` | The directory for evidence. The captures of QA go to GitHub from here |

`stack-build` also gets `GITHUB_TOKEN` and `GH_TOKEN` if the server has them. Load any other secret in the script that
needs it. Services that `stack-up` starts inherit its environment.

## Start the stand

Stands of different programs can run together. Put `STAND_ID` into the name of everything the script creates,
such as a Compose project or a database. Let the system pick free ports.

This example starts a Compose project. Its `web` service publishes port 8080 on a free port of the host.

```sh
#!/bin/sh
set -eu
docker compose --project-name "$STAND_ID" up --detach --wait >&2
address="http://$(docker compose --project-name "$STAND_ID" port web 8080)"
echo "$address" >"$STAND_STATE/address"
echo "Shop: $address"
echo "Sign in as octocat with the password demo"
```

- **Return.** Leave the services in the background and exit 0 once a user can reach the system.
- **Print the way in on standard output.** QA finds addresses, credentials, and commands there, and uses nothing
  that this output leaves out. The program keeps the text out of T3's journal and GitHub. When it asks you about a
  milestone, the question in T3 gives the command that shows it.
- **Write the log to standard error.** Its last 3,000 characters appear in T3. Keep credentials out of it.
- **Accept a repeated start.** After a lost reply the program runs `stack-up` again with the same `STAND_ID` and
  `STAND_STATE`. Reuse what the first start created.
- **Leave the worktrees clean.** Write to `STAND_STATE`, to `STAND_EVIDENCE` or to a path Git ignores.

QA opens a web page in the browser of T3 on the server. When QA reports a browser that fails to start, set that browser up as
T3's guide on [remote access](https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md) says. A container
often needs `T3CODE_SERVER_BROWSER_SANDBOX=0` in the environment of the server.

When `stack-up` fails, the program stops the stand and starts a review loop in the platform repository. That loop
writes a test that reproduces the failure, then repairs the cause. The program starts the stand once more from the
repaired commit. If that start fails too, it [builds the milestone again](program.md#check-a-milestone).

## Request builds

`stack-build` asks a build service for what the stand needs, such as images of the commits in the
worktrees, and returns at once. Let `stack-up` wait for the results.

Skip finished and pending builds: the program calls the script before each start, and again after a loop
moves the platform's commit. When a request fails or times out, the program reports it and starts the stand anyway.

## Run end-to-end tests

The program appends the names of the requested tests to the command, each as one argument. Without arguments,
run every test. In a `package.json` script, end the command with `--` as in the example.

- Test the stand with this `STAND_ID`. Read its address from `STAND_STATE`.
- Exit with a nonzero code when a test fails. Print the action, the expected result, and the actual result.
  A loop that repairs the test reads this output.
- Leave every worktree at its commit without modified or untracked files. The program checks them before
  and after the tests.

The program records the start and the result of each run. If the server stops before the result, nobody knows what the
tests changed. The program then pauses. [Cancel it and go on](program.md#go-on-with-a-program) with a fresh stand.

## Ask for a missing prerequisite

Exit 75 from `stack-build`, `stack-up` or `stack-e2e` to report something no code change can supply, such as access to
a service or a tool on the host. End standard error with the missing item, the page or command that provides it, and
the steps. Leave secrets out.

```sh
command -v docker >/dev/null || {
  echo "Docker missing. Install it on the T3 server: https://docs.docker.com/engine/install/" >&2
  exit 75
}
```

The program stops the stand and asks you. Follow the instructions, then answer `again` to retry on the same commits.
The answer `stop` ends the program and leaves the work on its branch.

A milestone whose build didn't pass waits for your decision anyway. That question then shows the instructions as well, with
`again` beside `merge`, `drop`, and `stop`. After `again` the program brings the stand up for you to look at and asks the
question again.

## Stop the stand

`stack-down` runs in a temporary checkout of the commit that the stand started from. `STAND_REPO_PLATFORM` names that
checkout. It lacks files that Git ignores, such as installed packages. The other variables
have the values that `stack-up` got.

```sh
#!/bin/sh
set -eu
docker compose --project-name "$STAND_ID" down --volumes >&2
```

- Remove everything `stack-up` created, also after a partial start.
- Exit 0 when nothing remains, also on a repeated stop. Exit with another code when something does.
- Touch resources of this `STAND_ID` alone.

After a failure the program runs `stack-down` once more. After a second failure it pauses before any merge, new build or
next milestone. Fix the cause, then [resume the run](follow.md#states). The program reserves its worktrees until a stop
succeeds, also after you cancel it.

## Limits

| What | Limit | Effect |
| --- | --- | --- |
| Time of a script | 1 hour | The program stops the script and every process in its group. After a timed-out `stack-up` or `stack-e2e` the milestone counts as not checked |
| Output of a script | 64 MiB | The program counts the script as failed |
| A file of evidence | 500 KiB | QA submits a smaller capture |

## Find output and evidence

The program keeps these files in [T3's data directory](follow.md#find-the-work), readable by the server's user alone.
`<stand>` numbers the stands of a milestone: `3-1` marks the first check of milestone 3, and `3` a stand that started
to show you the work.

| Path under `workflow-files/<run>/` | Content |
| --- | --- |
| `stand-<STAND_ID>/<stand>/<script>.out` | Standard output. `stack-up.out` holds addresses and credentials |
| `stand-<STAND_ID>/<stand>/<script>.log` | Standard error |
| `state/<STAND_ID>/<stand>/` | `STAND_STATE` |
| `evidence-<STAND_ID>/<stand>/` | `STAND_EVIDENCE` |

A repeated QA session gets a new directory beside the first, `evidence-<STAND_ID>/<stand>-recapture-<random>/`.
The captures also go to the branch `qa/<program>/m<n>-<k>` of the platform repository. The
milestone's issue links them.

To see which stands T3 still records, run this in the folder of the workflows:

```sh
bin/stand-report.mjs
```

```text
Stand cbab0dc6-m1 | program run cbab0dc67a97bfd736a76b795f361d32: paused | run result: absent
  Related program runs: none found
  Docker ps (Compose project cbab0dc6-m1): 1
  Saved stack logs: none found
Docker counts cover only the matching Compose project in the current context.
```

The report reads T3, Docker, and the saved logs. It counts running containers of a Compose project named after
`STAND_ID`. When no program run in the report still works, [go on with the program](program.md#go-on-with-a-program).
The new run stops the recorded stand first.
