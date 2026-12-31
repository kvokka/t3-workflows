---
type: Guide
title: Connect a project
description: Give a project what each workflow needs, and check it before a run costs anything.
tags: [projects, setup, review-loop, epic, program]
---

# Connect a project

A run needs a committed command for the full checks of your project. An `epic` and a `program` need more.
[Install the workflows](install.md) first.

| Project setup | `review-loop` | `epic` | `program` |
| --- | --- | --- | --- |
| Repository registered in T3, with [full checks](#give-a-project-its-checks) | Yes | In every repository | In every repository |
| Clean checkout on a branch | Yes | Uncommitted edits stay out of the run | Uncommitted edits stay out of the run |
| [Map of the repositories](product.md) | No | Yes | For a product with more than one repository |
| GitHub `origin` and a `gh` account that may write to it | No | With an issue | Yes |
| [Trusted users](#choose-trusted-users) | No | With an issue | To answer on its issue |
| [Goal and stand](#prepare-a-program) | No | No | As its guide describes |

## Give a project its checks

Commit the mise task `check` in each repository. With the task layout of Engineering Principles, all three
workflows use it without a `t3.json`. Register the main checkout with `t3 project add`.

In `mise.toml`, include the file that lists your tasks.

```toml
[task_config]
includes = ["tasks.toml"]
```

In `tasks.toml`, give `check` a command or dependencies. A project with `lint` and `test` tasks can use both.

```toml
[check]
depends = ["lint", "test"]
```

The workflow runs `mise run --continue-on-error check` so independent tasks finish after a failure.
It sets `MISE_OVERRIDE_CONFIG_FILENAMES=mise.toml` to keep local overrides out of the run. Put mise on the server's
`PATH`. The project check reads the task definitions at the selected commit and checks the options of mise.
It never runs your tasks. Run the command yourself before you start a workflow.

A project without that task can give the workflow a shell command in the `scripts` array of `t3.json` instead.

```json
{
  "scripts": [
    { "name": "ci", "command": "bun run test" }
  ]
}
```

For [T3 Code actions](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/t3-json.md#project-actions-scripts),
you can keep a `ci` action that calls `mise run check`. The workflow runs the task once. If the action names another
command, the project check reports a conflict. Move any extra checks into the task before you remove the action.
Keep the actions that [prepare a worktree](product.md) or [build and test a stand](stand.md).

The command runs every check of the project and has to pass within 300 seconds, or you
[raise the limit](#change-the-time-limits). A run counts CI as failed when the command changes files that Git tracks or
leaves new ones, so add its output to `.gitignore`.

## Check the project

The check tells you whether a run can start. It reads files, Git, T3, and GitHub, and leaves them unchanged. To test
your access, it starts a push as a dry run. Your `pre-push` hooks run during that push. To read another commit than that of
the checkout, it creates a temporary worktree and removes it again.
Run it in the checkout where a review loop will work. For `epic` and `program`, run it in the platform repository.
If your server uses its own data directory, take the path to it in place of `~/.t3`.

```sh
~/.t3/workflows/bin/check-project.mjs
```

| Option | Value | Default |
| --- | --- | --- |
| `--workflow` | `review-loop`, `epic`, or `program` | `review-loop` |
| `--base` | Branch or commit from which the run starts | `HEAD` |
| `--goal` | File with the goal of a `program` | None |
| `--program` | ID of a `program` to [go on with](#check-a-program-before-it-goes-on) | None |
| `--issue` | Address of the issue of that program | The issue that T3 or GitHub shows for the ID |

Each line starts with its result. In the lines, `platform` stands for the repository where you run the check.

```text
ok   platform CI: `bun run test` within 300 seconds, one test within 20
ok   platform in T3: registered
note platform laws: Engineering Principles is not installed here: sessions get no laws from it
```

| Start | Meaning |
| --- | --- |
| `ok` | This part works. |
| `note` | A run can start. The line describes an effect you may want to change. |
| `fail` | A run can't start. The line gives the cause. |

The exit code 0 means that a run can start. With 1 the project lacks something, and with 2 an option has a wrong value.

A review loop works in the checkout itself. The check fails there on a detached `HEAD`, on uncommitted or untracked
files, and on a `--base` outside the branch. It can't see whether another run still holds the checkout. An `epic` and a `program` start from commits. The check then prints a `note` for
uncommitted files.

The line about the push tells you that `origin` answers, that your credentials let you write, and that the hooks on
your machine accept the branch `t3-workflows/access-check`. A dry run can't show whether GitHub protects a branch or whether
a hook on the server refuses the commits. You learn this at the first push of the run.

## Change the time limits

A run stops the CI at its limit and counts it as failed. Agents learn both limits and never raise them.
Write yours into `mise.toml` in the root of the repository and commit the file. A run reads the values from the commit it starts at,
so you can set limits even without mise.

```toml
[env]
CI_BUDGET_SECONDS = 600
TEST_BUDGET_SECONDS = 30
```

| Variable | Limit | Default |
| --- | --- | --- |
| `CI_BUDGET_SECONDS` | Seconds for the full check command, including a cold build | `300` |
| `TEST_BUDGET_SECONDS` | Seconds for one test. Agents treat a slower test as a defect. Your test runner has to enforce it. | `20` |

Both need a positive whole number. A run takes a value from the environment of the T3 server when `mise.toml` has none.

## Load secrets in a script

Project commands start with the environment of the T3 server, without its credentials. A run finds these by
their names:

| Part of the name | Examples |
| --- | --- |
| `TOKEN`, `SECRET`, `PASSW`, `PASSPHRASE`, `CREDENTIAL`, or `API_KEY` | `GITHUB_TOKEN`, `DB_PASSWORD` |
| The word `KEY` or `PAT`, set off by `_` | `SIGNING_KEY` |

When a script needs a secret, let the script load it. The scripts of a [stand](stand.md#variables) get fewer variables.

## Use an issue on GitHub

To start an epic with an issue, sign in with `gh auth login` on the server. The account needs write access to every
repository. Keep the repositories under one owner, because each member gets an issue under that of the epic.

GitHub refuses a branch that changes `.github/workflows/` when the token lacks the scope `workflow`. If your epics or
programs touch these files, add it.

```sh
gh auth refresh --scopes workflow
```

The check reports a gap on GitHub, or a push that `origin` refuses, as a `note`. An epic without an issue starts all the
same.

## Share laws between the repositories

With [Engineering Principles](clients.md#add-project-laws-to-each-session), sessions in a member can read the laws of the
platform. Add this to `.engineering-principles.toml` in the root of `shop-api` and commit it.

```toml
platform = "octocat/shop"
platformPath = "../shop"
```

While a member lacks these keys, the check prints a `note` for it.

## Prepare a program

A [program](program.md) works in one repository or in a product with a map.

1. Push the repository to GitHub, and sign in with `gh auth login`. A program reports to an issue there and opens one if you
   give it none.
2. Write the goal into a file such as `PRD.md` and commit it. You can also pass the goal as text. Choose another name
   than `ROADMAP.md`, where the program keeps its plan.
3. For QA or end-to-end tests, add the scripts of a [stand](stand.md). Without them, a milestone that needs these checks
   counts as not checked.
4. Run the check with the goal.

   ```sh
   ~/.t3/workflows/bin/check-project.mjs --workflow program --goal PRD.md
   ```

### Check a program before it goes on

A program [goes on](program.md#go-on-with-a-program) from its own branches, whatever your checkouts show. Give the check the
ID of the program. The branch `program/<id>` shows it.

```sh
~/.t3/workflows/bin/check-project.mjs --workflow program --goal PRD.md --program <id>
```

```text
ok   program: https://github.com/octocat/shop/issues/7 goes on, and an epic builds each milestone
ok   platform commit: 4f0c… in /code/shop: program/1a2b3c4d on origin, which is ahead of this clone
ok   api commit: 90de… in /code/shop-api: the recorded start, without a branch program/1a2b3c4d yet
```

The check fails while an earlier run of the program waits, or while its worktree has uncommitted work. It also fails while
another checkout has its branch. The line tells you how to go on.

All further lines describe these commits. The check fetches commits that your clone lacks and moves no branch. If the program
got an existing issue and T3 no longer knows it, add `--issue` with its address. The check takes and refuses an address as the
run does. The line `note program: no issue names it as its own, so a run opens one` can also mean that the ID has a
mistake. When an issue has the marker of the program without proof, the check fails with
[the message of the run](commands.md#check-an-issue-without-proof).

The check counts the same records on the issue as the run: those that this T3 server wrote and those that the
[key in your settings](connect-commands.md#keep-a-signed-and-sealed-copy) signed. It fails with `wrote no record of` when
it can prove none. Then add the key that signed them to your settings, or start a new program from the branches.

## Choose trusted users

On GitHub, anybody may write a comment. Agents see the text of trusted users, and
[commands on issues](commands.md) need one too. List them in `engineering/trusted-users.toml`.

```toml
github = ["octocat"]
```

1. Add the people whose issues and comments count. An agent's account on this list can give commands too, so leave it out
   unless you want that.
2. Commit the file and push it to the default branch. A run reads the list there on GitHub.
3. Run the check with `--workflow epic` or `--workflow program`. The line `trusted users` shows the names and their source.

| Lists | Trusted users |
| --- | --- |
| The project has a list | The users in it. With an empty list, a run trusts nobody. |
| The project has none | Those in your own list, `engineering-principles/trusted-users.toml` under `XDG_CONFIG_HOME`, or under `.config` in the home directory without that variable |
| Neither exists | Nobody |

When somebody outside the list edits a text, it loses its trust. A later edit by a trusted user doesn't bring it back.
If GitHub doesn't show the whole history of a text, a run withholds it too.

The list counts again right before each session. A comment of somebody who has left it reaches no further session. If they
wrote the issue that gave the run its task, the run [waits for you](follow.md#states).
