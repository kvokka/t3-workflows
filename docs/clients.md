---
type: How-to
title: Prepare Claude Code and Codex
description: Let Codex review without write access, give your agents the skills that start runs, and add the laws of your project to each session.
tags: [installation, claude-code, codex, skills, laws]
---

# Prepare Claude Code and Codex

Verified `2026-12-26T03:18:29Z` on commit `517d67ec94e7a03c4553e4679dc8d0aa80b01c9d`.

A first review loop runs without these steps. An `epic` and a `program` need the first one unless you give their reviews to
Claude. [Install the workflows](install.md) before you start.

## Let Codex review

A review reads and never writes. Each review works in a copy of the commit, and a hook refuses every tool that could
change something. Claude Code finds the hook in the copy. Codex takes hooks from you alone, so set this one up if Codex
reviews. By default it does in `epic` and `program`, and in a `review-loop` once you give it the role `reviewer`.

1. Add the hook to the home of Codex. Run these commands once, in your clone of `t3-workflows`.

   ```sh
   hooks="${CODEX_HOME:-$HOME/.codex}/hooks.json"
   test -s "$hooks" || echo '{}' > "$hooks"
   jq --arg command "node '$PWD/workflows/bin/read-only.mjs'" \
     '.hooks.PreToolUse += [{matcher: "*", hooks: [{type: "command", command: $command, timeout: 60}]}]' \
     "$hooks" > "$hooks.new" && mv "$hooks.new" "$hooks"
   ```

2. Start `codex`. It asks you to review the new hook. Read its command and trust it. The command `/hooks` shows it later.
3. [Check a project](connect.md#check-the-project) for an `epic`. The line `reviewers` says that reviews `can only read`.

A provider instance of T3 with a home of its own needs the same steps there, with `CODEX_HOME` set to that directory.
Codex then calls the hook in all your sessions, and it lets every tool pass outside a review. When you move the clone,
correct the path in `hooks.json` and trust the hook again.

To do without this step, [give the roles](settings.md#roles) `architect` and `seam_reviewer` to Claude. By default they
review on Codex.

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
[Engineering Principles](https://github.com/kvokka-agent/engineering-principles). With it, each session gets the laws of your project.

| Sessions | Preset | Effect |
| --- | --- | --- |
| Planning, coding, and reviews | `coder` | The session reads the laws for code and gets those that match its change. |
| QA and summaries | `utility` | The session works without laws, and the plugin blocks its edits to the worktree. |

In an epic, each repository [connected to the platform](connect.md#share-laws-between-the-repositories) also gets the
shared laws at the revision of that epic. Before its first session, a run checks these presets with the plugin
in every repository it can work in, and stops if the plugin refuses one.

A commit can also break a page or a law that the plugin has to read. The plugin then refuses each new session in that
repository. The run repeats this check before each session and after each session that commits. The session that
broke the page gets the message of the plugin. It corrects the page and gives a new report. The run asks you before CI
when the correction fails or the session gives none. It also asks when it can't read the answer of the plugin to the
last check.

1. Install the [programs the plugin requires](https://github.com/kvokka-agent/engineering-principles#requirements). Your GitHub
   account needs read access to that repository.
2. Install the plugin in Claude Code.

   ```sh
   claude plugin marketplace add kvokka-agent/engineering-principles
   claude plugin install engineering-principles@engineering-principles
   ```

3. Install it in Codex. Then start `codex` and trust the hooks of the plugin, as you did with the hook for reviews.

   ```sh
   codex plugin marketplace add kvokka-agent/engineering-principles
   codex plugin add engineering-principles@engineering-principles
   ```

4. [Check a project](connect.md#check-the-project). The line `platform laws` says
   `Engineering Principles accepts coder and utility`.

After each update of the plugin, Codex leaves its hooks out until you trust them again. Its sessions would then work
without laws, so the project check fails and each run stops with the name of the instance. The same happens when Codex has
no hook of the plugin for an event that the plugin needs. The message lists these events.

A run looks for the plugin in the profile of each provider instance that its roles use. It starts `claude plugin list` or
`codex plugin list` with the program, the home directory, and the variables from the settings of the instance in T3. For Claude Code it
adds `--settings` and `--plugin-dir` from the launch arguments.

| Profiles with the plugin | Effect |
| --- | --- |
| All in use | The run checks each role with the plugin of its own profile |
| Some | The project check prints a `note` with the instances that lack it. Their sessions work without laws. Install the plugin in these profiles too |
| None | The project check prints a `note`. The run works without project laws |
