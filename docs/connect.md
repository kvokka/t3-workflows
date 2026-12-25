---
type: Guide
title: Connect a project
description: Give a project what the workflows need, check it, and start the first review loop.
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

## Start a first review loop

Run the commands in the main checkout of your project. The loop works there, on the branch you check out in step 6.

To try the steps without a project of your own, create a small one in the directory that contains your clone
of `t3-workflows`.

```sh
mkdir shop && cd shop && git init -b main
echo '{ "name": "shop", "type": "module", "scripts": { "test": "node --test" } }' > package.json
git add package.json && git commit -m "chore: create the shop"
```

1. Write `t3.json` in the root of the repository. Replace `npm test` with the command that runs every check
   of your project. If the file exists, add the entry to its `scripts`.

   ```json
   {
     "scripts": [
       { "name": "ci", "command": "npm test" }
     ]
   }
   ```

2. Run that command once. It has to pass within 300 seconds, or you [raise the limit](#change-the-time-limits).
   A run counts CI as failed when the command changes files that Git tracks or leaves new ones.
   Add its output to `.gitignore`. The status then shows your own edits alone.

   ```sh
   npm test
   git status --short
   ```

3. Commit the file, and `.gitignore` if you changed it.

   ```sh
   git add t3.json
   git commit -m "chore: name the CI command for T3"
   ```

4. Register the checkout in T3. The output starts with `Added project`.

   ```sh
   t3 project add "$PWD"
   ```

5. [Check the project](#check-the-project). Fix each line that starts with `fail`.
6. Create the branch for the work.

   ```sh
   git switch -c export-orders
   ```

7. Write the task into a file outside the repository. Agents see this text and your repository. State
   the goal, the limits, and how to check the result.

   ```sh
   task=$(mktemp)
   cat > "$task" <<'END'
   Export orders as CSV

   Add `src/export.js` with a function `toCsv(orders)`. It returns the header `id,total` and one line per order.
   Done when tests cover two orders, an empty list, and a total with cents.
   END
   ```

8. Start the run with a new key. After a lost reply, repeat the last command with the same key.
   T3 then returns the same run.

   ```sh
   key=$(node -p 'crypto.randomUUID()')
   echo "$key"
   run=$(t3 workflow start review-loop --key "$key" --json \
     --input "$(jq -n --arg project "$PWD" --rawfile task "$task" '{$project, $task}')" | jq -r .run.runId)
   echo "$run"
   ```

9. Leave the checkout alone while the run works. In the app, choose **Open workflows** in the command palette.
   In a shell, print the state and the steps.

   ```sh
   t3 workflow show "$run"
   ```

10. Wait for the state `completed`. The result at the end of the output says `"disposition": "passed"`.
    Read the commits. The loop leaves pushing and merging to you.

    ```sh
    git log --oneline main..export-orders
    ```

A `waiting` run may have a question for you, and a `stopped` run gives its reason. [Follow a run](follow.md)
covers each state. The sessions use the permissions that T3 gives new threads. By default they run commands without
your approval.

## Check the project

The check tells you whether a run can start. It reads files, Git, T3, and GitHub, and leaves them unchanged.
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

Each line starts with its result. In the lines, `platform` stands for the repository where you run the check.

```text
ok   platform CI: `npm test` within 300 seconds, one test within 20
ok   platform in T3: registered
note laws: Engineering Principles is not installed here: sessions get no laws from it
```

| Start | Meaning |
| --- | --- |
| `ok` | This part works. |
| `note` | A run can start. The line describes an effect you may want to change. |
| `fail` | A run can't start. The line gives the cause. |

The exit code 0 means that a run can start. With 1 the project lacks something, and with 2 an option has a wrong value.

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

3. Give every repository a `ci` script, as in the [first steps](#start-a-first-review-loop). An epic works in new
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
Each clone needs a folder name of its own and an `origin` that matches the map.

### Use an issue on GitHub

To start an epic with an issue, sign in with `gh auth login` on the server. The account needs write access to every
repository. Keep the repositories under one owner, because each member gets an issue under that of the epic.
If `gh` picks another repository than `origin`, run `gh repo set-default` in the clone.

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

The check then prints `connected to the platform`.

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

A text loses its trust when somebody outside the list edits it.
