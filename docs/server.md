---
type: Guide
title: Run and update the server
description: Run T3 Code with the workflows as a background service or a desktop app, and update the workflows without losing a run.
tags: [installation, t3-code, updates]
---

# Run and update the server

[Install the workflows](install.md) first. That page starts the server in a terminal.

| Part of this page | State of its commands |
| --- | --- |
| [Background service](#background-service) | Unverified. The test machine had no service manager |
| [Desktop app](#desktop-app) | The copy works with `t3 serve`. The app itself remains unverified |
| [Update](#update) | Unverified as a whole. The commands of the clone work |

## Background service

A restart stops the turns of running agents.

```sh
echo "T3CODE_WORKFLOWS=\"$PWD/workflows\"" >> "${T3CODE_HOME:-$HOME/.t3}/service.env"
t3 service restart
```

## Desktop app

Without the variable, T3 loads the folder `workflows` in its data directory. Copy the workflows there and restart the app.
The command replaces files with the same names. Workflows of your own with other names remain.

```sh
mkdir -p "${T3CODE_HOME:-$HOME/.t3}/workflows"
cp -R workflows/. "${T3CODE_HOME:-$HOME/.t3}/workflows/"
```

## Update

Update after the last run has ended. A run belongs to the version it started with. After a restart without that version,
T3 can't continue it.

1. List the unfinished runs. An empty output means that you can go to step 3.

   ```sh
   for state in running waiting paused; do t3 workflow list --status "$state"; done
   ```

2. For each run in the output, wait for its end or [cancel it](follow.md). A new run can go on with its work after the update.
3. Get the new version in the clone.

   ```sh
   git pull --ff-only
   ./install.sh
   ```

   The script also replaces the [skills](clients.md#give-your-agents-the-skills) of your agents with those of the new version.
4. If you copied the workflows, delete the old copy and copy them again.
5. Restart the server and [check the installation](install.md#check-the-installation).
