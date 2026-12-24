# Move the T3 workflows into this repository

The T3 Code workflows `program`, `epic`, `review-loop` and `github-comment` live in the owner's dotfiles,
[kvokka/dotfiles](https://github.com/kvokka/dotfiles), under `homedir/dot_t3/workflows/`. They move here so that
a workflow release is separate from an update of the dotfiles. Remove this file once every criterion below is met
or the owner drops it.

## What moves and what stays

| Here | In the dotfiles |
| --- | --- |
| The workflows, their prompts, tests and review record | The T3 server, its settings and secrets |
| The skills `epic`, `review-loop` and `project-bootstrap` | The provider profiles `claude-coder` and `codex-coder` |
| `tools/t3-context.py`, its index and tests | The settings file described below |
| The CI of all of these | The installed version of the workflows |

T3 reads one workflow folder per server and keeps provider instances in server settings. A project can only
turn an instance on or off. The profiles therefore belong to the machine.

## Decided by the owner

1. **The dotfiles are optional.** The workflows run on their own defaults when the settings file is missing. The
   dotfiles override the defaults they want to change.
2. **Defaults name T3's built-in instances**, `claudeAgent` and `codex`. The dotfiles replace them with
   `claude-coder` and `codex-coder`.
3. **Defaults use the short names of Anthropic models**, such as `opus` and `sonnet`, so that a new release
   needs no change here.
4. **Settings live in one declarative file** in the dotfiles, not in a JavaScript module.
5. **Trusted people come from the Engineering Principles list**, not from a constant in the code. The agent's own
   GitHub account is not on it.
6. **The `/t3` commands on GitHub issues stay.** Each connected repository keeps a fixed link to its local
   checkout for now. Revisit it when T3 gives a workflow the list of projects.
7. **Repositories that use the workflows stay untouched.** The work covers this repository and the dotfiles.

## Settings

Proposed: `t3-workflows/settings.toml` under `$XDG_CONFIG_HOME`, or under `.config` in the home directory. Every
key is optional. This example shows an override of each kind.

```toml
language = "English"

[instances]
claude = "claude-coder"
codex = "codex-coder"

[roles.reviewer]
client = "claude"
model = "opus"
effort = "high"

[repositories]
"octocat/shop" = "~/work/shop"
```

| Role | Client | Default model | Effort |
| --- | --- | --- | --- |
| `architect`, `seam_reviewer`, `coder` | `codex` | `gpt-6.3-astra` | `high` |
| `plan_reviewer`, `seam`, `reviewer` | `claude` | `opus` | `high` |
| `scout` | `claude` | `sonnet` | `high` |
| `qa` | `codex` | `gpt-6.1-terra` | `medium` |
| `summarizer` | `codex` | `gpt-6.1-terra` | `high` |

- T3 resolves `opus` and `sonnet` through its model catalog, which the server refreshes hourly. The catalog has no
  such names for Codex, so the Codex defaults name a release and need an update here when one is replaced.
- A run reads the file once, at its start, and keeps the values. A later edit reaches new runs only.
- A missing file means the defaults. A file that does not parse, an unknown key or an unusable value stops the run
  and names the key.
- Node has no TOML parser. Ship `smol-toml` with the release.
- Timeouts, limits, prompts and schemas stay in the code.

The current code has to change for this:

- `review-loop.mjs` infers the client from the instance name, so the built-in `codex` would get Claude's part of
  the brief. Take the client from the role.
- The briefs name the subagents `helper` and `writer`, which only the coder profiles define. Give every use a
  fallback for an instance without them.
- `lib/github.mjs` passes comments of every collaborator to the agents. Pass only those of trusted people.
- `lib/connected.mjs`, `lib/owner-language.mjs` and the defaults in `lib/sessions.mjs` give way to the settings.

## Installation

Proposed. T3 keeps reading its own folder, `workflows` in the T3 home. Neither a merge nor a pull in a checkout of
this repository touches it.

The dotfiles name a released version. A script that chezmoi runs on each apply compares it with the installed one:

| State | Result |
| --- | --- |
| Same version | Nothing happens |
| Nothing installed yet | The version is installed |
| Another version, no unfinished runs | The folder is replaced as a whole |
| Another version, and a run is `running`, `waiting` or `paused` | The old version stays. The script names the runs. The rest of the dotfiles is applied |
| Another version, and the server does not answer | The old version stays, and the script says why |

A replacement must never expose a half-written folder to T3, which reloads files as they change.

## Order

1. Move the files with their Git history. Adapt paths, CI and instructions.
2. Add the settings and the trusted list. Tests run without the dotfiles.
3. Release the first version on the owner's request.
4. In one dotfiles change, add the settings file and the install script, and remove everything that moved. Apply it
   when no run is unfinished.

The installed workflows keep working from the dotfiles until the last step.

## Acceptance

- [ ] With no settings file, a review loop on a synthetic project starts its coder on `codex` and its reviewer on
      `claudeAgent` with `opus`.
- [ ] With the owner's file, the same loop uses `codex-coder` and `claude-coder`.
- [ ] An unknown key stops a run before its first session and appears in the error.
- [ ] An edit of the file during a run changes nothing in that run.
- [ ] A comment of someone outside the trusted list reaches no agent and starts no command.
- [ ] A command written by the agent's account starts nothing.
- [ ] An apply with a new version during an unfinished run keeps the old folder, and the run finishes after a
      restart of the server.
- [ ] The same apply without unfinished runs leaves no file of the old version behind.
- [ ] The dotfiles hold no workflow code, tests or CI, and no mention of the old paths.

## Open question

A project keeps its trusted list in `engineering/trusted-users.toml`. Engineering Principles trusts nobody without
that file, so `/t3` commands stop working in a connected repository that lacks it. The proposal is to use the
owner's personal list, `engineering-principles/trusted-users.toml` in the same configuration directory, for such a
repository. This departs from the rule and needs the owner's approval.
