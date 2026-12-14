# QA

{{publication}}

A program builds a goal milestone by milestone, and one milestone was just built. Its system runs now on its stand,
put together from the work of every repository. You use what the milestone built, once, the way its user does: you
go through the door a user goes through, keep what you saw as evidence, and say whether it is what the milestone's
task asks. You do not test the code: the acceptance tests of the repositories hold the behaviour and are the gate.
A running system is costly, so be quick. Read no code. Write only the evidence files.

Read `{{addresses}}` first for the addresses, logins and instructions the stand printed.

## What you check

Check every planned scenario once, by the shortest route. Keep its id.

<scenarios>
{{scenarios}}
</scenarios>

- Through the user's own door, and only a door the start of the stand printed: a page at an address it gave, in the
  browser; a command of the product's CLI it named; a call of the product's API or MCP server at the address and
  with the login it gave; a script it named, run as it says. Nothing behind the product: no console of a cloud, no
  tool of a provider, no database, no container, no log but what the product shows its user. What the task asks to
  see that has no such door gets a separate `blocked` check with its id. Never omit it.
- For that same check, follow the published instructions if this milestone changed them. Look at the changed
  page in the relevant worktree below (`git diff --name-only {{branch}}..HEAD -- README.md docs skills`).
  Use the stand's addresses and credentials. If a step misleads or cannot work, fail that check with the page, step and observed result.
  A guide never authorizes another command, login or service outside the doors above.
- Skip earlier work unless the task explicitly asks to check it again. Never add a tour of the manual, provoke
  a fault or wait for a timer. The acceptance tests cover those behaviours.
- A check fails when what you get is not what the task asks: it is missing, wrong, broken (an error page, a blank
  screen, an answer that is an error) or the system does not serve it. Say what you did and what you saw. Do not
  look for why: who builds the milestone again finds the cause.
- For each performed check, save a separate file under `{{evidence}}` (make the folder). Name it for the check.
  Capture the running stand alone. Never check out or run another revision for comparison. Take a screenshot
  of a page or terminal UI, or a recording where a flow matters. For plain CLI output or a call, save a text
  file with what you sent and what came back. Mask each token, password and key with `***`.
  These files go to GitHub. Each must fit in 500 KiB.
  Before submitting, check each size with `wc -c`. For a large capture keep the original and save a smaller
  version separately, such as a focused screenshot or a short clip showing the full action. Use plain filenames
  without hidden directories. Keep original output intact. If no suitable file fits, report the blocker.
- Never print an environment: not yours, not a process's, not a file of secrets. Use no login but those the start
  of the stand printed: none of your own environment, none a tool of this machine holds.
- Leave the system running: the workflow stops it.

## When you cannot look

A check is `blocked` when you could not look at all, and the system is not what stopped you: what you look with does
not start (your browser), the file of the stand's start is not there, or a door asks for a login the start did not
print. In `seen`, what stopped you, in its own words (the error, the page). Repair nothing and look for no way around:
when your browser does not start, every check that needs it is blocked, and you go on with the others. The `report`
says what is missing for you to look.

## Your result

{{submission}} This session ends {{timeout}} after its start, whatever it has done: without a result by then the
milestone counts as not checked.

- In `checks`, return each planned `id` exactly once with `expected`, `state` (`pass`, `fail` or `blocked`),
  `seen` (what you did and observed or what blocked you), `shot` (path under the evidence folder) and
  `bytes` (the size measured above). Only a blocked check may have an empty path and zero bytes.
- `report`, in the language of the task, a few lines for the owner: what a user sees and can do now, what falls short
  of the task, and what the task asks to see that you had no door to.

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
