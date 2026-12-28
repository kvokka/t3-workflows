---
type: Quickstart
title: Run a first review loop
description: Give a project its CI command, register it in T3, and take a small task to a reviewed commit.
tags: [review-loop, projects, first-run]
---

# Run a first review loop

Verified `2026-12-27T15:39:40Z` on commit `48f8fef04d78640d152fb64def81f1aa078cd1cf`.

[Install the workflows](install.md) first and keep the server running. This page takes a project from its CI command to a
reviewed commit.

Run the commands in the main checkout of your project. The loop works there, on the branch you check out in step 6.

To try the steps without a project of your own, create a small one in the directory that contains your clone
of `t3-workflows`.

```sh
mkdir shop && cd shop && git init -b main
echo '{ "name": "shop", "type": "module", "scripts": { "test": "bun test --pass-with-no-tests" } }' > package.json
git add package.json && git commit -m "chore: create the shop"
```

1. Write `t3.json` in the root of the repository. Replace `bun run test` with the command that runs every check
   of your project. If the file exists, add the entry to its `scripts`.

   ```json
   {
     "scripts": [
       { "name": "ci", "command": "bun run test" }
     ]
   }
   ```

2. Run that command once. It has to pass within 300 seconds, or you [raise the limit](connect.md#change-the-time-limits).
   A run counts CI as failed when the command changes files that Git tracks or leaves new ones.
   Add its output to `.gitignore`. The status then shows your own edits alone.

   ```sh
   bun run test
   git status --short
   ```

3. Commit the file, and `.gitignore` if you changed it.

   ```sh
   git add t3.json
   git commit -m "chore: name the CI command for T3"
   ```

4. Register the checkout in T3. The output starts with `Added project`.

   ```sh
   t3 project add "$PWD"
   ```

5. [Check the project](connect.md#check-the-project). Fix each line that starts with `fail`.
6. Create the branch for the work.

   ```sh
   git switch -c export-orders
   ```

7. Write the task into a file outside the repository. Agents see this text and your repository. State
   the goal, the limits, and how to check the result.

   ```sh
   task=$(mktemp)
   cat > "$task" <<'END'
   Export orders as CSV

   Add `src/export.js` with a function `toCsv(orders)`. It returns the header `id,total` and one line per order.
   Done when tests cover two orders, an empty list, and a total with cents.
   END
   ```

8. Start the run with a new key. After a lost reply, repeat the last command with the same key.
   T3 then returns the same run.

   ```sh
   key=$(bun -p 'crypto.randomUUID()')
   echo "$key"
   run=$(t3 workflow start review-loop --key "$key" --json \
     --input "$(jq -n --arg project "$PWD" --rawfile task "$task" '{$project, $task}')" | jq -r .run.runId)
   echo "$run"
   ```

9. Leave the checkout alone while the run works. In the app, choose **Open workflows** in the command palette.
   In a shell, print the state and the steps.

   ```sh
   t3 workflow show "$run"
   ```

10. Wait for the state `completed`. The result at the end of the output says `"disposition": "passed"`.
    Read the commits. The loop leaves pushing and merging to you.

    ```sh
    git log --oneline main..export-orders
    ```

A `waiting` run may have a question for you, and a `stopped` run gives its reason. [Follow a run](follow.md)
covers each state. The sessions use the permissions that T3 gives new threads. By default they run commands without
your approval.

The other workflows need [more from a project](connect.md).
