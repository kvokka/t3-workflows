---
type: Reference
title: Settings
description: Choose the language of reports, the provider instances and the model of each role, and find what a settings error means.
tags: [settings, configuration, models]
---

# Settings

The workflows run without a settings file. To change a default, create `t3-workflows/settings.toml`
in the directory that `XDG_CONFIG_HOME` names. Without that variable, use `.config` in the home directory
of the user who runs the T3 server. The file uses Tom's Obvious, Minimal Language (TOML).
You write this file, and a run reads it.

With this file you read reports in German, and reviewers work with more effort.

```toml
[owner]
language = "German"

[roles.reviewer]
effort = "xhigh"
```

[`check-project`](connect.md#check-the-project) reads the file and reports its errors.

## Keys

Each group has its own table. Omit a key to keep its default.

| Key | Value | Default |
| --- | --- | --- |
| `owner.language` | Language of the texts you read, such as questions and summaries. Agents write English to each other. | `"English"` |
| `owner.t3_url` | Address where you open T3, such as `https://t3.example.org`. Links in reports and issues start with it. Give `http` or `https`, a host, and a path if T3 has one. Leave out a user name, a password, a query, and a fragment. | The address the server listens on |
| `instances.claude` | Provider instance that runs the client `claude` | `"claudeAgent"` |
| `instances.codex` | Provider instance that runs the client `codex` | `"codex"` |
| `roles.<role>` | Table with the [client, model, and effort](#roles) of a role | See the roles |
| `commands.identity` | Path of an SSH key that [signs the comments of runs and seals their input](connect-commands.md#keep-a-signed-and-sealed-copy) | None |
| `commands.repositories` | Table that maps `"owner/repository"` to the path of its main checkout, for [commands on issues](commands.md) | Empty |

T3 lists its provider instances under **Settings → Providers**. The defaults come with T3.

Write a path from the directory of the settings file, or start it with `~/` for the home directory.

## Roles

A role describes the work of a session. The client decides which instance runs it.

| Role | Work | Client | Model | Effort |
| --- | --- | --- | --- | --- |
| `architect` | Plans an epic or a milestone | `codex` | `gpt-6.3-astra` | `high` |
| `plan_reviewer` | Reviews a plan | `claude` | `opus` | `high` |
| `scout` | Reads a repository before the plan | `claude` | `sonnet` | `high` |
| `seam` | Builds an interface between repositories | `claude` | `opus` | `high` |
| `seam_reviewer` | Reviews that interface | `codex` | `gpt-6.3-astra` | `high` |
| `coder` | Writes and commits the code | `codex` | `gpt-6.3-astra` | `high` |
| `reviewer` | Reviews finished work | `claude` | `opus` | `high` |
| `qa` | Uses the product on a [stand](stand.md) | `codex` | `gpt-6.1-terra` | `medium` |
| `summarizer` | Writes the summary | `codex` | `gpt-6.1-terra` | `high` |

| Key of a role | Values |
| --- | --- |
| `client` | `claude` or `codex` |
| `model` | A model that the instance offers in T3. A Claude model also goes by a short name, such as `opus`, which T3 resolves to a release. |
| `effort` | An effort that the model takes. Most models take `low`, `medium`, `high`, `xhigh`, and `max`. Codex has models that also take `ultra`. |

A role keeps the default of each key you leave out. When you change its client, set `model` too.

### Checks before a session

T3 looks up the version, the sign-in, and the models of each client. It repeats that check while the server runs and
keeps the result in `caches/<instance>.json` in its data directory, `~/.t3` by default. Before its first session, a run
compares its roles with that file. It stops in these cases:

- T3 doesn't have the instance or has it turned off.
- The instance runs another client than the role needs.
- T3 couldn't find the client, or the client has no sign-in.
- The instance doesn't offer the model, or the model doesn't take the effort.

| Run | Roles it checks |
| --- | --- |
| Review loop | `coder`, `reviewer`, `summarizer` |
| Epic | All except `qa` |
| Program | All |

The reviewers under `planReviewers` in the input replace the role `plan_reviewer`.

You can add your own models to an instance in T3. If T3 has no options for such a model, a run accepts any effort for
Codex and `low` to `max` for Claude.

After its start, a server needs some seconds for the first check. Until T3 has written the file, a run waits for it, for
up to 30 seconds.

### Use one client

This file gives every role to Claude. The other roles run on Claude by default.

```toml
[roles.architect]
client = "claude"
model = "opus"

[roles.seam_reviewer]
client = "claude"
model = "opus"

[roles.coder]
client = "claude"
model = "opus"

[roles.qa]
client = "claude"
model = "sonnet"

[roles.summarizer]
client = "claude"
model = "sonnet"
```

To use Codex alone, set `client = "codex"` and a Codex model for `plan_reviewer`, `scout`, `seam`,
and `reviewer`.

## Choose roles for one run

The input of `review-loop`, `epic`, and `program` takes `roles` with the same names and keys.
A choice there replaces the settings for that run and the runs it starts.

```json
{ "roles": { "reviewer": { "model": "sonnet" }, "coder": { "client": "claude", "model": "opus" } } }
```

## Time of an edit

A run reads the file in its first step and keeps the values. An edit during the run changes nothing in it, also when a
later run or command on the same issue has other settings. T3
refuses a run whose input contains the field `settings`.

| Run | Settings it uses |
| --- | --- |
| A run you start | The file at that moment |
| An epic or a review loop that another run starts | Those of the run that started it |
| The next milestone of a program | The file at the start of that milestone |
| A [command on an issue](commands.md) | The file when the command arrives |

## Errors

An error in the file ends a run as `stopped` before its first session. A role that fails the
[checks](#checks-before-a-session) has the same effect. The reason lists every wrong key. With an error in the file, the
workflows also leave commands on issues unanswered.

| Message | Fix |
| --- | --- |
| `does not parse as TOML` | Correct the syntax. Quote each text and each `owner/repository`. |
| `unknown key owner.languge` | Correct the spelling. |
| `language belongs to owner: write it as owner.language` | Move the key into the table that the message names. |
| `roles.coder must be a table with client, model or effort` | Write `[roles.coder]` and put the model under `model`. |
| `roles.coder.client must be claude or codex` | Use one of these clients. To choose an instance, set `instances`. |
| `roles.coder.model: codex has no model opus. It offers …` | Choose a model from the list, or change `client` too. Update the client if the message says that a newer version adds your model. |
| `roles.coder.effort: gpt-6-luna on codex takes low, medium, high, xhigh, max, not ultra` | Choose an effort from the list. |
| `instances.codex: codex is turned off in T3` | Turn it on under **Settings → Providers**, or choose another instance. |
| `instances.codex: … T3 did not find the program of codex` | Install the client on the server. Then refresh the instance under **Settings → Providers**. |
| `instances.claude: … claudeAgent was not signed in` | Sign in to the client on the server. Then refresh the instance under **Settings → Providers**. |
| `instances.codex: T3 has not found out yet what codex offers` | Start the T3 server. If it runs, refresh the instance under **Settings → Providers**, then start the run again. |
| `owner.t3_url must be an http or https address with a host` | Write the address as in `http://127.0.0.1:3773`. |
| `commands.repositories."shop" must be named owner/repository` | Use the full name from GitHub. |

An error in the input of a run has the same form, with keys such as `roles.coder.model` and `planReviewers[0].effort`.
T3 refuses an unknown role or key there when you start the run.
