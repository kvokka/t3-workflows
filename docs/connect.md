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
| Repository registered in T3, with a `ci` script in `t3.json` | Yes | In every repository | In every repository |
| Clean checkout on a branch | Yes | Uncommitted edits stay out of the run | Uncommitted edits stay out of the run |
| [Map of the repositories](#connect-the-repositories-of-a-product) | No | Yes | For a product with more than one repository |
| GitHub `origin` and a `gh` account that may write to it | No | With an issue | Yes |
| [Trusted users](#choose-trusted-users) | No | With an issue | To answer on its issue |
| [Goal and stand](#prepare-a-program) | No | No | As its guide describes |

## Give a project its checks

Write `t3.json` in the root of each repository, commit it, and register the main checkout with `t3 project add`.
[A first review loop](first-run.md) shows each step in an example project.

```json
{
  "scripts": [
    { "name": "ci", "command": "npm test" }
  ]
}
```

The command runs every check of the project and has to pass within 300 seconds, or you
[raise the limit](#change-the-time-limits). A run counts CI as failed when the command changes files that Git tracks or
leaves new ones, so add its output to `.gitignore`.

## Check the project

The check tells you whether a run can start. It reads files, Git, T3, and GitHub, and leaves them unchanged. To test
your access, it starts a push as a dry run. Your `pre-push` hooks run during that push. To read another commit than that of
the checkout, it creates a temporary worktree and removes it again.
Run it in the checkout where a review loop will work. For `epic` and `program`, run it in the platform repository.
Replace `../t3-workflows` with the path to your clone.

```sh
node ../t3-workflows/workflows/bin/check-project.mjs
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
ok   platform CI: `npm test` within 300 seconds, one test within 20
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
Write yours into `mise.toml` in the root of the repository and commit the file. A run reads the values from the file itself,
so your project doesn't need mise.

```toml
[env]
CI_BUDGET_SECONDS = 600
TEST_BUDGET_SECONDS = 30
```

| Variable | Limit | Default |
| --- | --- | --- |
| `CI_BUDGET_SECONDS` | Seconds for the `ci` command, including a cold build | `300` |
| `TEST_BUDGET_SECONDS` | Seconds for one test. Agents treat a slower test as a defect. Your test runner has to enforce it. | `20` |

Both need a positive whole number. A run takes a value from the environment of the T3 server when `mise.toml` has none.

## Load secrets in a script

The scripts of `t3.json` start with the environment of the T3 server, without its credentials. A run finds these by
their names:

| Part of the name | Examples |
| --- | --- |
| `TOKEN`, `SECRET`, `PASSW`, `PASSPHRASE`, `CREDENTIAL`, or `API_KEY` | `GITHUB_TOKEN`, `DB_PASSWORD` |
| The word `KEY` or `PAT`, set off by `_` | `SIGNING_KEY` |

When a script needs a secret, let the script load it. The scripts of a [stand](stand.md#variables) get fewer variables.

## Connect the repositories of a product

An `epic` works across repositories. One of them, the platform repository, lists the others in a map.
In this example, `octocat/shop` holds the map and `octocat/shop-api` provides an API for it.

1. Clone every repository on the machine of the T3 server. In this example the clones lie side by side.

   ```sh
   git clone https://github.com/octocat/shop.git
   git clone https://github.com/octocat/shop-api.git
   ```

2. Write the map in `engineering/platform.toml` of `shop`.

   ```toml
   repositoriesPath = "../.."

   [repositories]
   api = "octocat/shop-api"
   ```

3. Give every repository a `ci` script, as [for every workflow](#give-a-project-its-checks). An epic works in new
   worktrees. If your checks need installed packages, add a script that installs them there.

   ```json
   {
     "scripts": [
       { "name": "setup", "command": "npm ci", "runOnWorktreeCreate": true },
       { "name": "ci", "command": "npm test" }
     ]
   }
   ```

4. Describe the system for the sessions that plan: what each repository does and how they work together. Write one or more
   Markdown pages in `engineering/docs/platform/` of `shop`.
5. Commit these files in each repository.
6. Register every clone in T3.

   ```sh
   t3 project add "$PWD/shop"
   t3 project add "$PWD/shop-api"
   ```

7. Check the product in the platform repository. The line `repositories` lists each member.

   ```sh
   cd shop
   node ../t3-workflows/workflows/bin/check-project.mjs --workflow epic
   ```

Now [start an epic](epic.md).

| Key of the map | Value |
| --- | --- |
| `repositoriesPath` | Directory with the clones of the members, starting from `engineering/`. A run looks for `octocat/shop-api` in the folder `shop-api` there. |
| `[repositories]` | A short name for each member with its full name on GitHub. Begin the short name with a letter or digit, then use letters, digits, `_`, or `-`. |

The name `platform` belongs to the platform repository. Short names have to differ in more than case, `-`, and `_`.
List every repository once, without the platform itself. Each clone needs a folder name of its own and an `origin` that
matches the map. Write `repositoriesPath` before `[repositories]`, as a relative path. The check and every run refuse a map
with another key.

### Use an issue on GitHub

To start an epic with an issue, sign in with `gh auth login` on the server. The account needs write access to every
repository. Keep the repositories under one owner, because each member gets an issue under that of the epic.

GitHub refuses a branch that changes `.github/workflows/` when the token lacks the scope `workflow`. If your epics or
programs touch these files, add it.

```sh
gh auth refresh --scopes workflow
```

The check reports a gap on GitHub, or a push that `origin` refuses, as a `note`. An epic without an issue starts all the
same.

### Share laws between the repositories

With [Engineering Principles](install.md#add-project-laws-to-each-session), sessions in a member can read the laws of the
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
   node ../t3-workflows/workflows/bin/check-project.mjs --workflow program --goal PRD.md
   ```

### Check a program before it goes on

A program [goes on](program.md#go-on-with-a-program) from its own branches, whatever your checkouts show. Give the check the
ID of the program. The branch `program/<id>` shows it.

```sh
node ../t3-workflows/workflows/bin/check-project.mjs --workflow program --goal PRD.md --program <id>
```

```text
ok   program: https://github.com/octocat/shop/issues/7 goes on, and an epic builds each milestone
note program: the starting records of platform, api are as GitHub shows them, not proven. The run takes those that this T3 server wrote or the key of commands.identity signed
ok   platform commit: 4f0c… in /code/shop: program/1a2b3c4d on origin, which is ahead of this clone
ok   api commit: 90de… in /code/shop-api: the recorded start, without a branch program/1a2b3c4d yet
```

All further lines describe these commits. The check fetches commits that your clone lacks and moves no branch. If the program
got an existing issue and T3 no longer knows it, add `--issue` with its address.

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
