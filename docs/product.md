---
type: How-to
title: Connect the repositories of a product
description: List the repositories of a product in a map, give each its checks, and find out whether an epic can start.
tags: [projects, setup, epic, program]
---

# Connect the repositories of a product

Verified `2026-12-27T15:40:32Z` on commit `48f8fef04d78640d152fb64def81f1aa078cd1cf`.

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

3. Give every repository its [full checks](connect.md#give-a-project-its-checks). If new worktrees need packages,
   mark the setup action in `t3.json`. This project has a mise task called `setup`.

   ```json
   {
     "scripts": [
       { "name": "setup", "command": "mise run setup", "runOnWorktreeCreate": true }
     ]
   }
   ```

   When an epic or program creates a worktree, it runs each marked action in order and waits for it.
   The task name alone never triggers a command. T3 Code has its own settings for actions you import.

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
   ~/.t3/workflows/bin/check-project.mjs --workflow epic
   ```

Now [start an epic](epic.md).

| Key of the map | Value |
| --- | --- |
| `repositoriesPath` | Directory with the clones of the members, starting from `engineering/`. A run looks for `octocat/shop-api` in the folder `shop-api` there. |
| `[repositories]` | A short name for each member with its full name on GitHub. Begin the short name with a letter or digit, then use letters, digits, `_`, or `-`. |

The name `platform` belongs to the platform repository. Short names have to differ in more than case, `-`, and `_`.
List every repository once, without the platform itself. Each clone needs a folder name of its own and an `origin` that
matches the map. Write `repositoriesPath` before `[repositories]`, as a relative path. The check and every run refuse a map
with another key.
