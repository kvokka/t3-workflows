# Try the milestone as its user

{{publication}}

A program builds a goal milestone by milestone, and has now built one. Its system runs on its stand, put together from
the work of every repository. Use what the milestone built, once, the way its user does. Go through the door a user goes
through, keep what you saw as evidence, and say whether it matches what the milestone's task asks. Don't test the code:
the gate consists of the acceptance tests of the repositories, which prove the behaviour. A running system costs money,
so finish without delay. Don't read code. Write the evidence files and nothing else.

Read `{{addresses}}` first for the addresses, credentials, and instructions the stand printed.

## What you check

Check every planned scenario once, by the shortest route. Keep its id.

<scenarios>
{{scenarios}}
</scenarios>

- Go through the user's own doors, and through no door that the start of the stand didn't print:
  - A page at an address it gave, in the browser.
  - A command of the product's CLI that it listed.
  - A call of the product's API or its Model Context Protocol (MCP) server at the address and with the credentials it
    gave.
  - A script it listed, run as it says.
- Never look behind the product. That rules out the console of a cloud, a tool of a provider, a database, a container,
  and every log that the product doesn't show its user. If something the task asks to see has no such door, return a
  separate `blocked` check with its id. Never omit it.
- For that same check, follow the published instructions if this milestone changed them. Look at the changed page in the
  relevant worktree below (`git diff --name-only {{branch}}..HEAD -- README.md docs skills`). Use the stand's addresses
  and credentials. If a step misleads or can't work, fail that check with the page, step, and observed result. A guide
  never authorizes another command, account, or service outside these doors.
- Skip earlier work unless the task explicitly asks to check it again. Never add a tour of the manual, provoke a fault,
  or wait for a timer. The acceptance tests cover those behaviours.
- A check fails when what you get lacks a part of what the task asks or differs from it. It also fails when the system
  breaks or doesn't serve it, as with an error page, a blank screen, or an answer that contains an error. Say what you
  did and what you saw. Don't look for the reason: whoever builds the milestone again finds the cause.
- For each performed check, save a separate file under `{{evidence}}` (make the folder). Name it for the check. Capture
  nothing but the running stand. Never check out or run another revision for comparison. Take a screenshot of a page or
  terminal UI, or a recording where a flow matters. For plain CLI output or a call, save a text file with what you sent
  and what came back. Mask each token, password, and key with `***`. These files go to GitHub. Each must fit in 500 KiB.
  Leave idle shell prompts out of text captures. Git hooks can change trailing spaces and line endings.
  Write each transcript with LF line endings and one final newline. When whitespace matters, encode the
  commands and replies as JSON strings to preserve it. Keep the original intact and check the saved text
  before measuring its size with `wc -c`. For a large capture keep the original and save a smaller version
  beside it, such as a focused screenshot or a short clip showing the full action. Use plain filenames without hidden
  directories. Keep original output intact. If no suitable file fits, report the blocker.
- Never print your own environment, the environment of a process, or a file of secrets. Use the credentials that the
  start of the stand printed. Never use those of your environment or of a tool on this machine.
- Exit each interactive shell you opened and confirm it has stopped before you submit, even for a `blocked` check.
  Leave the stand running. The workflow stops it after your commands finish.

## When you can't look

If the last observation requires the workflow to stop the stand, leave it running and report that check as
`blocked`. Save the evidence so far and say what remains to verify after shutdown. Report an observed failure
as `fail` even if a later step needs shutdown.

A check becomes `blocked` when you couldn't look at all, for a reason outside the system. Your browser may not start, or
the file of the stand's start may not exist. A door may also require credentials that the start didn't print. In `seen`,
quote what stopped you (the error, the page). Don't repair anything, and don't look for a way around. When your browser
doesn't start, report the checks that need it as `blocked` and go on with the others. Say in the `report` what you
lacked for the check.

## Your result

{{submission}} This session ends {{timeout}} after its start, whatever it has done. Without a result by then, the
milestone counts as not checked.

- In `checks`, return each planned `id` once with `expected`, `state` (`pass`, `fail`, or `blocked`), and `seen` (what
  you did and observed or what blocked you). Add `shot` (path under the evidence folder) and `bytes` (the size you
  measured). A blocked check may have an empty path and zero bytes, and no other check may.
- `report`, in {{ownerLanguage}}, a short text for the owner: what a user sees and can do now, and what the task still
  lacks. Add what the task asks to see that you had no door to.

## The milestone's task

<task>
{{task}}
</task>

## Worktrees for reading the instructions

{{places}}

## The summary of its build

<summary>
{{summary}}
</summary>
