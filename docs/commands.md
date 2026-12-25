---
type: Guide
title: Commands on issues
description: Start, stop, and resume an epic or a program with a comment on an issue, and connect a repository to these commands.
tags: [github, commands, webhooks, trust]
---

# Commands on issues

A trusted user can start and stop runs with a comment on a GitHub issue. Write the command as the whole comment.
[Connect the repository](#connect-a-repository) once before the first command.

| Comment | Effect |
| --- | --- |
| `/t3 program` | Starts a [program](program.md) with the title and text of the issue as its goal |
| `/t3 epic` | Starts an [epic](epic.md) with the title and text of the issue as its task |
| `/t3 stop` | Ends a program after its present milestone. An epic goes on to its end. |
| `/t3 stop!` | Cancels the run on this issue and every run it started. `/t3 STOP` does the same. |
| `/t3 resume` | [Goes on](#resume-a-run) with what failed, stopped, or ended on this issue. `/t3 continue` does the same. |
| `/t3 resume {"reviews": 4}` | Goes on in a new run [with other values](#change-the-input) |

The workflow marks a command it accepts with 👀 and replies on the issue. It answers an unknown command, such as
`/t3 help`, with the list. Commands also work for an epic or a program that you started in T3 with this issue.

- GitHub can deliver a comment more than once. The workflow carries out each comment once.
- The workflow ignores an older command that arrives after a newer one.
- An issue takes one start at a time. While its run works, the reply to another start gives the ID of that run.
- Agents never see a `/t3` comment.

## Permission to command

The checkout in your settings has to belong to the repository of the comment. The workflow obeys the [trusted users](connect.md#choose-trusted-users) of the repository. It skips a comment from anybody else
without a reply. It also skips an edited comment and a comment on a pull request. Write a new comment instead of
correcting an old one.

To start an epic or a program, trusted users must also have written the title and the text of the issue. Every edit counts,
also one that a trusted user corrected later. Otherwise the reply says who wrote in the text, and the run doesn't start. Copy such a request into an issue of your own after you read it.

## Resume a run

The effect of `/t3 resume` depends on the state of the work.

| State | Effect |
| --- | --- |
| A failed step has paused the run or a run it started | The step runs again. |
| The run works or waits for an answer | The run goes on. For a program, the command takes back an earlier `/t3 stop`. |
| The program ended, or you cancelled it | A new run [goes on with the program](program.md) at the next open milestone. |
| The epic ended without passing, or you cancelled it | A new epic starts [with the work so far](epic.md). It closes the issues of the old one. |
| T3 no longer has the version of the run | A new run takes its place, as after an end. |
| The epic passed | None. The reply says that nothing remains to build. |
| A review loop ended | None. Start a [loop that continues it](review-loop.md) in T3. |

A command on the issue of a milestone applies to its whole program, and one on the issue of a member to its whole epic.
There you can repeat a failed step and stop the work. Start a replacement on the issue of the program or epic itself.

### Change the input

A new run takes over the input of the run before it. To change it, append a JSON object with the
[fields of the epic](epic.md) or the [fields of the program](program.md).

```text
/t3 resume {"approvePlan": true, "roles": {"coder": {"client": "claude", "model": "opus"}}}
```

Each field replaces the old value as a whole, so give every [role](settings.md#choose-roles-for-one-run) you want to choose.
A run that still works keeps its input and refuses a change.

| Workflow | Fields you can change |
| --- | --- |
| `program` | `goal`, `base`, `autoMerge`, `milestones` |
| `epic` | `task`, `base`, `push` |
| Both | `approvePlan`, `ciCycles`, `reviews`, `roles`, `planReviewers`, `seamReview` |

Everybody who can read the repository can read your comment. Keep passwords and private plans out of it.

## Keep a signed and sealed copy

T3 stores the input of each program, and of each epic with an issue, in its data directory. A new server, or one that
lost this data, can't resume the run without the input. It also can't know which comments the runs wrote, since anybody
with the account of your agents could write the same words. With an SSH key in the settings, a run signs its comments
and adds an encrypted copy of the input to one of them.

1. Install [`age`](https://github.com/FiloSottile/age) on the machine of the server. This guide used version 1.3.2.
2. Create an SSH key without a passphrase in the [directory of your settings](settings.md). `age` accepts the types
   `ed25519` and `rsa`.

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

The next run adds the copy. Anybody who gets `input-key` can read the input in these comments. To resume on a new server, give it the
same key and sign in to `gh` with the same account. An edit to the comment makes the copy useless.

An input that exceeds the length of a GitHub comment ends the run or refuses the command. Commit the goal of a program
as a file and pass its path. For an epic, link the full description in a shorter `task`.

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
   node workflows/bin/connect-github.mjs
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
node workflows/bin/connect-github.mjs
unset GH_TOKEN
```

The address of the webhook contains a secret of this server. Run the script again after you replace the server or connect it to
T3 Connect anew. It puts the new address in place of the old one, so you can also run it at each start.
When two servers connect the same repository, the last one gets the comments.

GitHub can't deliver a comment while the server has stopped. To receive those of the last 24 hours at the next start, turn on
**Settings → Sharing & access → Hold webhooks while offline** in T3. You can also repeat a delivery on GitHub, in the
settings of the webhook.

## Fix a command without a reply

| Sign | Cause and fix |
| --- | --- |
| The comment gets no 👀 | Check that you belong to the trusted users and wrote a new comment on an issue. Then run `connect-github.mjs` again. |
| `t3 workflow list --status skipped` shows a run of `github-comment` | Read its reason. The settings may lack the repository, or its path may lead to a checkout of another one. |
| `t3 workflow list --status stopped` shows a run of `github-comment` | The [settings file](settings.md#errors) contains an error. |
| `t3 workflow list --status paused` shows a run of `github-comment` | Read the failed step with `t3 workflow show <run>`, fix the cause, and run `t3 workflow resume <run>`. |

| Message of `connect-github.mjs` | Fix |
| --- | --- |
| `No repository to connect` | Add one under `[commands.repositories]`. |
| `T3 has no workflow github-comment` | [Check the installation](install.md#check-the-installation). |
| `T3 Connect has had no tunnel here` | Connect the server with `t3 connect`. |
| `the hook's address answers` with a status | Read `t3 connect status`. |
| `is a checkout of` another repository | Correct the path in the settings. |
| `not connected` with an error of `gh` | Use an account or a token that administers the repository. |
