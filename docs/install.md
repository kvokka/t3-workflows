---
type: How-to
title: Install the workflows
description: Prepare a machine, load the workflows into a T3 Code server from a clone, and check that they registered.
tags: [installation, t3-code]
---

# Install the workflows

Verified `2026-12-27T15:37:38Z` on commit `48f8fef04d78640d152fb64def81f1aa078cd1cf`.

T3 Code loads the workflows from the folder `workflows` in its data directory, and you clone them right there. The steps
start on a Linux machine with an empty home directory. Skip those that your machine has behind it.


## Requirements

| Program | Tested version | Needed for |
| --- | --- | --- |
| [T3 Code](https://github.com/pingdotgg/t3code/blob/main/docs/user/install.md), with `t3` on `PATH` | 0.1.17 | The server that runs the workflows |
| [Claude Code](https://code.claude.com/docs/en/setup) as `claude` and [Codex](https://developers.openai.com/codex/cli) as `codex` | 2.1.355 and 0.180.0 | The sessions. With one of them, [give it every role](settings.md#use-one-client). |
| Git as `git` | 2.56.1 | The branches and commits of every run |
| Linux with `flock` from util-linux | 2.41.3 | The CI and other commands that a run starts |
| `timeout` and `tail` from coreutils | 0.10.0 of uutils | The same |
| [Mise](https://mise.jdx.dev/) as `mise` | 2026.12.20 | Projects that use mise tasks for checks or a stand |
| [Bun](https://bun.sh/docs/installation) as `bun` | 1.5.0 | The installation, the project check, the hook for reviews, the stands and the reports of a `program` |
| `jq` | 1.8.2 | The commands in these guides |
| [GitHub CLI](https://cli.github.com) as `gh` | 2.103.2 | `epic` with an issue, `program`, and commands on issues |
| [`age`](https://github.com/FiloSottile/age) and `ssh-keygen` from OpenSSH | 1.4.0 and 10.2p1 | `commands.identity` in the [settings](settings.md) |

Before its first session, a run tries the options it needs of each program it uses. For a missing or unsuitable program the
run ends. The message gives the version it found and the tested one.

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

1. Clone the repository into the folder where T3 looks for workflows.

   ```sh
   git clone https://github.com/kvokka/t3-workflows.git "${T3CODE_HOME:-$HOME/.t3}/workflows"
   cd "${T3CODE_HOME:-$HOME/.t3}/workflows"
   ```

   Git refuses a folder with files. If you have workflows of your own there, move them away first and put them back into
   the clone afterwards.

2. Install the package that the workflows need, and the [skills](clients.md#give-your-agents-the-skills) that let your
   agents start runs. The output ends with a line for each skill.

   ```sh
   ./install.sh
   ```

   It replaces folders named `epic` and `review-loop` in `~/.claude/skills` and `~/.agents/skills`, with any edit you
   made there. Your other skills remain.

3. Turn workflows on. In a running T3 app, use **Settings → Labs → Workflows**. Without the app, stop the server
   and add the key to its settings.

   ```sh
   settings="${T3CODE_HOME:-$HOME/.t3}/userdata/settings.json"
   mkdir -p "$(dirname "$settings")"
   test -s "$settings" || echo '{}' > "$settings"
   (umask 077 && jq '.workflowsEnabled = true' "$settings" > "$settings.new") && mv "$settings.new" "$settings"
   ```

4. [Start the server](#start-the-server), which finds the workflows by itself.
5. [Check the installation](#check-the-installation).

### Start the server

```sh
t3 serve
```

`t3 serve` keeps its terminal. Open another one for the next commands. To run T3 as a background service or a desktop app,
see [Run and update the server](server.md).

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
| `No workflow named review-loop is registered` | Compare the folder in the log with your clone. They differ if one of them lacked `T3CODE_HOME`, or if the server has a value for `T3CODE_WORKFLOWS`. |
| `A workflow definitions file was not loaded` in the log | Read the reason below it. For a missing `smol-toml`, run step 2 and restart the server. |
| `No running T3 Code server uses …` | Start the server, or set `T3CODE_HOME` to its data directory. |

Now [run a first review loop](first-run.md). An `epic` and a `program` also need [the hook for Codex](clients.md#let-codex-review).
