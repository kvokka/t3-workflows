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
| `owner.t3_url` | Address where you open T3, starting with `http://` or `https://`. Links in reports and issues use it. | The address the server listens on |
| `instances.claude` | Provider instance that runs the client `claude` | `"claudeAgent"` |
| `instances.codex` | Provider instance that runs the client `codex` | `"codex"` |
| `roles.<role>` | Table with the [client, model, and effort](#roles) of a role | See the roles |
| `commands.identity` | Path of an SSH key that [seals the input of runs](commands.md#keep-a-sealed-copy) | None |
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
| `model` | For `claude`, one of `opus`, `sonnet`, `haiku`, and `fable`, or a full name that starts with `claude-`. For `codex`, the name of a Codex model. |
| `effort` | `low`, `medium`, `high`, `xhigh`, or `max`. Codex also takes `ultra`. |

T3 resolves the short names of Claude models to a release. A run compares the model with the client and looks for the
instance in T3. It can't tell whether your account offers that model.

A role keeps the default of each key you leave out. When you change its client, set `model` too.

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

A run reads the file in its first step and keeps the values. An edit during the run changes nothing in it.

| Run | Settings it uses |
| --- | --- |
| A run you start | The file at that moment |
| An epic or a review loop that another run starts | Those of the run that started it |
| The next milestone of a program | The file at the start of that milestone |
| A [command on an issue](commands.md) | The file when the command arrives |

## Errors

An error in the file ends a run as `stopped` before its first session. An instance that T3 lacks, or that runs the other
client, has the same effect. The reason lists every wrong key. The workflows then leave commands on issues unanswered.

| Message | Fix |
| --- | --- |
| `does not parse as TOML` | Correct the syntax. Quote each text and each `owner/repository`. |
| `unknown key owner.languge` | Correct the spelling. |
| `language belongs to owner: write it as owner.language` | Move the key into the table that the message names. |
| `roles.coder must be a table with client, model or effort` | Write `[roles.coder]` and put the model under `model`. |
| `roles.coder.client must be claude or codex` | Use one of these clients. To choose an instance, set `instances`. |
| `roles.coder.model: opus does not run on the client codex. Name one of its models` | Change `client` and `model` together. |
| `roles.coder.effort must be one of low, medium, high, xhigh, max, ultra` | Choose an effort from the list for the role's client. |
| `owner.t3_url must be an http or https address` | Start the address with its scheme, as in `http://127.0.0.1:3773`. |
| `commands.repositories."shop" must be named owner/repository` | Use the full name from GitHub. |

Errors in the input of a run start with `The run's input:` and show the key in the same way.
T3 refuses an unknown role or key there when you start the run.
