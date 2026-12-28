---
type: Guide
title: Connect a repository to the commands
description: Create the webhook that reports comments to your server, and sign the records of runs. Includes fixes for a command without a reply.
tags: [github, commands, webhooks, secrets]
---

# Connect a repository to the commands

A trusted user can [start and stop runs](commands.md) with a comment on an issue once GitHub reports each comment to your
server.

Steps 3 to 6 of the connection need an account of T3 Connect. The developers of these guides had none, so nobody has run
these steps as written. Automatic tests cover `connect-github.mjs` with GitHub, T3, and the relay played.

## Connect a repository

GitHub reports each new comment to your T3 server through a webhook. The workflow reads the comment again from GitHub, so
a made-up request can't start anything.

1. [Prepare the project](connect.md) for the workflow you want to start, with its trusted users.
2. Add the repository and the path of its main checkout to your [settings](settings.md).

   ```toml
   [commands.repositories]
   "octocat/shop" = "../../code/shop"
   ```

3. Connect the server to [T3 Connect](https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md), which
   gives it a public address. Check the connection.

   ```sh
   t3 connect status
   ```

4. Create the webhooks. Run this command in your clone of `t3-workflows` on the machine of the server. It connects
   the repositories in your settings and waits up to two minutes for the server.

   ```sh
   bun --config=/dev/null --no-env-file workflows/bin/connect-github.mjs
   ```

5. Read the line for each repository.

   ```text
   octocat/shop: connected
   ```

6. Comment `/t3 help` on an issue. The workflow adds 👀 and replies with the commands.

To create a webhook, an account needs administrator rights in the repository. If your `gh` account lacks that right, ask the owner for a
[token with the scope `admin:repo_hook`](https://github.com/settings/tokens/new?scopes=admin:repo_hook). Paste it after the
first command.

```sh
read -rs GH_TOKEN && export GH_TOKEN
bun --config=/dev/null --no-env-file workflows/bin/connect-github.mjs
unset GH_TOKEN
```

The address of the webhook contains a secret of this server. Run the script again after you replace the server or connect it to
T3 Connect anew. It puts the new address in place of the old one, so you can also run it at each start. It reads
the settings alone and refuses an argument.
When two servers connect the same repository, the last one gets the comments.

GitHub can't deliver a comment while the server has stopped. To receive those of the last 24 hours at the next start, turn on
**Settings → Sharing & access → Hold webhooks while offline** in T3. You can also repeat a delivery on GitHub, in the
settings of the webhook.

## Keep a signed and sealed copy

T3 stores the input of each program, and of each epic with an issue, in its data directory. A new server, or one that
lost this data, can't resume the run without the input. It also can't know which comments the runs wrote, since anybody
with the account of your agents could write the same words. With an SSH key in the settings, a run signs its comments
and adds an encrypted copy of the input to one of them.

1. Install [`age`](https://github.com/FiloSottile/age) on the machine of the server. This guide used version 1.3.2.
2. Create an SSH key without a passphrase in the [directory of your settings](settings.md). `age` accepts the types
   `ed25519` and `rsa`, the latter with at most 8,192 bits.

   ```sh
   mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/t3-workflows"
   cd "${XDG_CONFIG_HOME:-$HOME/.config}/t3-workflows"
   ssh-keygen -t ed25519 -N "" -f input-key
   ```

3. Add the key to `settings.toml` there.

   ```toml
   [commands]
   identity = "input-key"
   ```

4. Save a copy of `input-key` in your password manager. Without this file, nobody can open the sealed
   copies or prove the comments.

The next run adds the copy. An issue that a run without a key opened gets a signature with its next plan. Each run signs with the key in the settings at its start. A later change of the settings
has no effect on a run at work. A run that writes on GitHub first tries the key and ends if it can't sign.

Anybody who gets `input-key` can read the input in these comments. To resume on a new server, give it the
same key and sign in to `gh` with the same account. An edit to the comment makes the copy useless.

An input that exceeds the length of a GitHub comment ends the run or refuses the command. Commit the goal of a program
as a file and pass its path. For an epic, link the full description in a shorter `task`.

## Fix a command without a reply

| Sign | Cause and fix |
| --- | --- |
| The comment gets no 👀 | Check that you belong to the trusted users and wrote a new comment on an issue. Then run `connect-github.mjs` again. |
| `t3 workflow list --status skipped` shows a run of `github-comment` | Read its reason. The settings may lack the repository, or its path may lead to a checkout of another one. |
| `t3 workflow list --status stopped` shows a run of `github-comment` | Read its reason. The [settings file](settings.md#errors) contains an error, the server lacks a program, or the key of `commands.identity` can't sign. It also ends when somebody edited the comment or its writer has left the list. Fix the cause and write a new comment. A stop works without the key, though the issue then lacks a reply. |
| `t3 workflow list --status paused` shows a run of `github-comment` | Read the failed step with `t3 workflow show <run>`, fix the cause, and run `t3 workflow resume <run>`. |

| Message of `connect-github.mjs` | Fix |
| --- | --- |
| `No repository to connect` | Add one under `[commands.repositories]`. |
| `T3 has no workflow github-comment` | [Check the installation](install.md#check-the-installation). |
| `T3 Connect has had no tunnel here` | Connect the server with `t3 connect`. |
| `the hook's address answers` with a status | Read `t3 connect status`. |
| `is a checkout of` another repository | Correct the path in the settings. |
| `not connected` with an error of `gh` | Use an account or a token that administers the repository. |
| `Nobody can tell whether GitHub has taken the webhook` | Run the script again once GitHub answers. |
