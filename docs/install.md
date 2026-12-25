---
type: Guide
title: Install the workflows
description: Load the workflows into a T3 Code server from a clone, check that they registered, and update them.
tags: [installation, t3-code, updates]
---

# Install the workflows

T3 Code loads the workflows from one folder of a clone. The steps start on a Linux machine with an empty home
directory. Skip those that your machine has behind it.

## Requirements

| Program | Tested version | Needed for |
| --- | --- | --- |
| [T3 Code](https://github.com/pingdotgg/t3code/blob/main/docs/user/install.md), with `t3` on `PATH` | 0.1.17 | The server that runs the workflows |
| [Claude Code](https://code.claude.com/docs/en/setup) and [Codex](https://developers.openai.com/codex/cli) | 2.1.355 and 0.180.0 | The sessions. With one of them, [give it every role](settings.md#use-one-client). |
| Git | 2.56.1 | The branches and commits of every run |
| Linux with `flock` and `timeout`, from util-linux and coreutils | 2.41.3 for util-linux | The CI and other commands that a run starts |
| Node.js with npm | 26.12.0 | The installation, the project check, and the reports of a `program` |
| `jq` | 1.8.2 | The commands in these guides |
| [GitHub CLI](https://cli.github.com) | 2.103.2 | `epic` with an issue, `program`, and commands on issues |

## Prepare the machine

1. Sign in to Claude Code.

   ```sh
   claude auth login
   ```

2. Sign in to Codex.

   ```sh
   codex login
   ```

3. Give Git the name and email for the commits of your agents. Skip this step if `git config --global user.email`
   prints an address.

   ```sh
   git config --global user.name "Octocat"
   git config --global user.email "octocat@example.com"
   ```

4. To use GitHub, sign in to its CLI and let Git use the same account.

   ```sh
   gh auth login
   gh auth setup-git
   ```

## Install

If your server uses its own data directory, set `T3CODE_HOME` in every shell that runs a command of these guides.
Otherwise the command talks to another server.

1. Clone the repository. Keep the clone, since T3 reads the workflows from it.

   ```sh
   git clone https://github.com/kvokka/t3-workflows.git
   cd t3-workflows
   ```

2. Install the package that the workflows need. Do this before you start the server. The output starts with
   `added 1 package`.

   ```sh
   npm ci --omit=dev --ignore-scripts --prefix workflows
   ```

3. Turn workflows on. In a running T3 app, use **Settings → Labs → Workflows**. Without the app, stop the server
   and add the key to its settings.

   ```sh
   settings="${T3CODE_HOME:-$HOME/.t3}/userdata/settings.json"
   mkdir -p "$(dirname "$settings")"
   test -s "$settings" || echo '{}' > "$settings"
   (umask 077 && jq '.workflowsEnabled = true' "$settings" > "$settings.new") && mv "$settings.new" "$settings"
   ```

4. [Start the server](#start-the-server) with the folder of the workflows.
5. [Check the installation](#check-the-installation).

### Start the server

The variable `T3CODE_WORKFLOWS` gives the server the absolute path of the folder. Choose the row that matches
how you run T3, and run its commands in the clone.

| T3 runs | Commands |
| --- | --- |
| In a terminal | `T3CODE_WORKFLOWS="$PWD/workflows" t3 serve` |
| As a [background service](https://github.com/pingdotgg/t3code/blob/main/docs/user/background-service.md) | [Add the variable to its environment](#background-service) |
| As a desktop app | [Copy the folder](#desktop-app) |

`t3 serve` keeps its terminal. Open another one for the next commands.

#### Background service

A restart stops the turns of running agents.

```sh
echo "T3CODE_WORKFLOWS=\"$PWD/workflows\"" >> "${T3CODE_HOME:-$HOME/.t3}/service.env"
t3 service restart
```

#### Desktop app

Without the variable, T3 loads the folder `workflows` in its data directory. Copy the workflows there and restart the app.
The command replaces files with the same names. Workflows of your own with other names remain.

```sh
mkdir -p "${T3CODE_HOME:-$HOME/.t3}/workflows"
cp -R workflows/. "${T3CODE_HOME:-$HOME/.t3}/workflows/"
```

### Check the installation

Look for `Workflows registered` in the output of `t3 serve`. A service writes it to `userdata/logs/boot-service.log`
in the data directory. The entry shows the folder and lists `epic`, `github-comment`, `program`, and `review-loop`,
each with `@` and its version. `Workflows are on` follows.

In the app, **Open workflows** in the command palette shows them under **Definitions**. In a shell,
this command prints `github-comment`.

```sh
t3 workflow hooks --json | jq -r '.[].workflow'
```

| Message | Fix |
| --- | --- |
| `Workflows are off on this server` | Turn them on as in step 3. |
| `No workflow named review-loop is registered` | Check that the server got `T3CODE_WORKFLOWS` and that the path in the log matches your clone. |
| `A workflow definitions file was not loaded` in the log | Read the reason below it. For a missing `smol-toml`, run step 2 and restart the server. |
| `No running T3 Code server uses …` | Start the server, or set `T3CODE_HOME` to its data directory. |

Now [run a first review loop](first-run.md).

## Give your agents the skills

The skills `review-loop` and `epic` let an agent start and follow runs from a chat. Copy them for each client you use.

```sh
mkdir -p "$HOME/.claude/skills" "$HOME/.agents/skills"
cp -R skills/review-loop skills/epic "$HOME/.claude/skills/"
cp -R skills/review-loop skills/epic "$HOME/.agents/skills/"
```

Claude Code reads the first directory and Codex the second. Start a new session. Claude Code then offers
`/review-loop` and `/epic`, and Codex lists both skills after `$`.

## Add project laws to each session

The workflows run without the Claude Code and Codex plugin
[Engineering Principles](https://github.com/kvokka/engineering-principles). With it, each session gets the laws of your project.

| Sessions | Preset | Effect |
| --- | --- | --- |
| Planning, coding, and reviews | `coder` | The session reads the laws for code and gets those that match its change. |
| QA and summaries | `utility` | The session works without laws, and the plugin blocks its edits to the worktree. |

In an epic, each repository [connected to the platform](connect.md#share-laws-between-the-repositories) also gets the
shared laws at the revision of that epic. A run checks these presets with the plugin before its first session
and stops if the plugin refuses one.

1. Install the [programs the plugin requires](https://github.com/kvokka/engineering-principles#requirements). Your GitHub
   account needs read access to that repository.
2. Install the plugin in Claude Code.

   ```sh
   claude plugin marketplace add kvokka/engineering-principles
   claude plugin install engineering-principles@engineering-principles
   ```

3. Install it in Codex. Then start `codex` and trust the hooks of the plugin in `/hooks`.

   ```sh
   codex plugin marketplace add kvokka/engineering-principles
   codex plugin add engineering-principles@engineering-principles
   ```

4. [Check a project](connect.md#check-the-project). The line `laws` says `Engineering Principles accepts coder and utility`.

The run looks for the plugin with `claude plugin list` in the default profile of Claude Code. For a provider instance with another
profile, install the plugin there too.

## Update

Update after the last run has ended. A run belongs to the version it started with. After a restart without that version,
T3 can't continue it.

1. List the unfinished runs. An empty output means that you can go to step 3.

   ```sh
   for status in running waiting paused; do t3 workflow list --status "$status"; done
   ```

2. For each run in the output, wait for its end or [cancel it](follow.md). A new run can go on with its work after the update.
3. Get the new version in the clone.

   ```sh
   git pull --ff-only
   npm ci --omit=dev --ignore-scripts --prefix workflows
   ```

4. If you copied the workflows or the skills, delete the old copies and copy them again.
5. Restart the server and [check the installation](#check-the-installation).
