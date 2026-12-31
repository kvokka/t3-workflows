---
type: Guide
title: Change a workflow
description: Change steps, results, prompts, or stored data without breaking an unfinished run.
tags: [workflows, steps, versions, prompts]
---

# Change a workflow

A run can wait for days while you edit the code it continues with. Read the [owner's decisions](decisions.md) first and
find the module in the [architecture](architecture.md). Tested with T3 Code 0.1.17.

## Choose a place for the behaviour

1. Look for a feature of T3 first. Then look for an existing step or session whose result can answer the need.
2. Put routing, counting, deduplication, and expiry in code. Ask an agent for judgement.
3. Put a value that a person chooses in the settings or the run's input. Keep time limits, prompts, and schemas in the
   code.

## Steps

T3 stores the result of a step under its name. After a restart it runs the body of the workflow again and returns the
stored results. The code between the steps runs once more after each pause and restart.

- Create a step with `step` or `step.try` from `src/engine/step.mjs`. They store a result as indented text that a person
  can read on the run's page. A direct `T3.step` shows one line of JSON.
- Give each step a name that no other step of the run has. Include the round, repository, or attempt.
- Read clocks, random values, files, Git, and services inside a step.
- Derive each value between steps from the input and from stored results.
- Put the field a reader needs first. T3 shows the start of a result in the row of its step.
- Keep credentials and the output of `stack-up` out of results. `exec` and `call` take the credentials of the server out of
  what a program says to people. A program that you start in another way needs `forPeople` from `src/engine/secrets.mjs`. Read
  its JSON with `parsed`, since an error of `JSON.parse` quotes the text.
- Begin a step that relies on a checkout with `asRecorded` and the last state the run has of it, and go on with the state it gives.
  Wrap the reading of a file there into `whileThere` with the same look. `src/runs/ownership.mjs` has both. A change by
  somebody else then pauses the run. The step returns any other failure.
- Read what later steps use, such as a command or a limit, at the commit that the run knows. A look after the read doesn't show what the step had read.
- Take what another run needs from the store. `t3 workflow show` cuts a result after 8,000 characters.
- T3 runs the body again after a wait in a pool too. A step that relies on an earlier look at something outside has to look
  again. `executionOf` in `src/engine/executions.mjs` tells one execution of the body from another. `lastLook` there makes such a look right before a
  session or a question.
- The T3 server starts a process for each command, and the larger the server, the longer that takes. Ask Git once for what
  a step needs and pass the answer on.
- Run a script that takes minutes through `live`. It adds what the script prints to the run's page once a minute.

| You need | Use | On failure |
| --- | --- | --- |
| A result that the run can't continue without | `step` | The run pauses. T3 tries again after 5, 20, and 80 minutes, or when someone resumes it |
| A result whose failure the run handles or reports | `step.try` | The step returns `{ outcome: "failed", reason }` |
| The same where a person can have to act first, such as around a script in a checkout | `step.try` with `asks: true` | An error of `forPerson` pauses the run. The step returns every other one |

## Retries

A step can run twice when T3 stops between the effect and the record of its result.

1. Add `retry: READ_RETRY` to a step that reads. T3 then makes one more attempt at once.
2. Omit `retry` from a step that writes, starts a run, or cancels one. A look may note what it saw in the store, if the last note alone
   counts. `tests/support/runtime.mjs` lists the prefixes of such records in `AGAIN` and fails a test for any other write.
3. Before a write, look for the result of an earlier attempt. GitHub writes look for a marker, a branch, or a relation.
   Take a marker, a key, a tag, a file name, or an empty file for a hint alone. Before the write, record a random word in
   the store and put it into what you make. A match proves it. Read a list or a history back to the thing itself. The newest
   page can lack it.
4. Run a command of Git that writes tracked files into a checkout by `gitAfter`, with the check for
   [what it would delete](architecture.md#work-that-git-would-delete).
5. Keep what the step needs to recognize its own effect until the journal has the result. After the end of the effect the
   step can still run again, and a person can have changed the thing by then. Never undo that change. To change a part of a
   text where people write, use `amend` in `src/github/texts.mjs`. Mark what you put there, so that a later change finds
   it and nothing that a person wrote.
6. If you can't find out whether an action happened, fail with a message that tells the owner what to check.
7. Before a command of a person takes effect, check in the same step that they may still give it. `act` in
   `github-comment.mjs` does that, and `answer` does it for a reply. Use `report` for a reply about something that has taken
   effect. Give it the `request` of the issue if the step acts for a task from there. An answer from an
   earlier step can have aged by days. After a no, end the run, since a paused one keeps what it reserved.
8. Start a child with `child` or `launch` from `src/runs/runs.mjs`, and a run that goes on after this one with `startNext`.
   They reserve its key first.
9. Pass `checkout` to a session that writes in a worktree, with the state it has to find there as `at`. Its result has the
   state it left as `left`. `onBranch` with `creator` refuses another worktree in its place, also after a pause of days. Pass `lender` to a child that gets a worktree of its parent.
10. After a session or a script, accept the state of the checkout through `leftBy`, `afterScript`, or `setUp`. They find out
   [who changed it](architecture.md#who-changed-a-checkout) after a stop. Pass the state they return to the next script as
   its `check`. A second look would take what came between for the work of the run. Give them the id of the run, since the
   answer of a person counts for that run alone. An advice in an error has to work: try it in the test.
11. Make a private file with `inputFile` or `workingCopy` of `src/engine/scratch.mjs`. The clean-up leaves a file that a run
   made there in another way.

## Sessions

- Start a session through `persist` or `oneShot` in `src/sessions/persist.mjs`, or through `attempt` in
  `src/sessions/brief.mjs`. They add the preset and move a brief that exceeds T3's limit to a private file.
- Take the model and preset from `sessionOf(settings, role)`. A new role needs its default in `src/settings/roles.mjs`
  and a row in the [settings reference](../../docs/settings.md).
- Pass `next` for a session that commits, with the sessions that can start on its commit. The plugin then checks the
  commit for them.
- Start a new session after a long wait. The [decision on sessions](decisions.md#sessions) gives the reason.

### Start a thread

Let [`attempt`](../../src/sessions/brief.mjs) put the role's preset first, before any task text. The message limit includes the header
and the optional revision line even when the brief goes into a file.
For a task across repositories, pass the revision file from [`writeRefs`](../../src/project/refs.mjs) as `refs`.
Keep it with the run's private files until the sessions finish.

Before launch, the workflow checks the preset in the target checkout with the selected profile's plugin.
It passes the same file with `--refs`. The `laws` step lists laws that arrive in parts. A refusal stops the launch.
Check the [instance and hooks](../../docs/clients.md#check-the-active-profile) before retrying.
Report the failure and get the owner's approval before switching instances.
A preset controls reading. For a reviewer, also [restrict tools](architecture.md#sessions-without-write-access).

Pass `thread` alone in place of `preset` and `refs` for a correction or continuation. The original selection stays
with the thread. To change it or recover from a refused first prompt, start a new thread.

### Check the result

Give the agent a `returns` schema and include `{{submission}}` in the prompt. It tells the agent to call
`t3_submit_output` once the work finishes. T3 asks the same thread to correct a result that doesn't fit.
Without a schema, [T3 can return a placeholder](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/workflows.md#wait-for-delegated-work)
when the agent doesn't answer. A text step can report `done` even when a hook blocked the prompt before
the model saw it.

Check `result.outcome` before using `result.value`. A completed run can return a failed step.
If the agent uses `delegate_task`, inspect the answer even when the task reports `completed`.
The client can supply a status summary in place of the requested answer.
Check the requested content and any files before saving the result or starting dependent work.
The [summary schema](../../src/loop/schemas.mjs) rejects blank text. The [loop](../../src/loop/end.mjs) saves
a summary for reuse when the outcome equals `done` and reports a failed attempt without saving it.

The [session tests](../../tests/sessions/brief.test.mjs) cover refusals and corrections.
[Check the clients](tests.md#check-agent-sessions) before you roll out a change to session startup.

## Comments and issues

- Pass the id of the run that writes to `comment`, `close`, `abandon`, `ownIssue`, and `subIssue`. They sign with the key of
  its settings. Never keep the key per issue, since two runs on one issue can have different settings.
- A marker counts after its [proof](architecture.md#proof-of-authorship) by `proven`, `madeAs`, or `madeAmong` in
  `src/github/proof.mjs`, whatever account wrote it.
- Give each thing that a run says a marker of its own. `proven` returns one comment for each marker, in the order in which runs
  said them first. Take the last one for the newest, and never the order of GitHub.

## Results and inputs

A schema of T3 drops an unknown field without a message. The played T3 in the tests rejects it.

1. Refuse an unknown key where a person writes the value, as `Choices` in `src/settings/run.mjs` does.
2. Change a parent and its child together. The `parent` field of an input contains what a run hands to the child it
   starts.
3. Check limits and combinations before the first session. Use the key in the error.
4. Update the input table in the workflow's guide in `docs/`.

## Data that a later run reads

Code, prompts, and documents serve the latest version alone. Leave out fallbacks for an older input, setting, or run.
These records form the exception, since people need them to go on with a program. Keep old records readable, or convert
them in the same change.

| Record | Read by |
| --- | --- |
| Keys that [stay in the store](architecture.md#keys-in-the-store-of-t3) | `continue`, `/t3 resume`, and a program that goes on |
| Markers such as `<!-- t3 program … -->` in issues and comments | Every later command and run on that issue |
| The closing record of a milestone | Every later run of the program |
| Branch names and stash messages | A run that takes over unfinished work |

Add a field as optional. Test it with a record that lacks it.

## Prompts

- One of the first steps of a run stores the text of its prompts. An edit applies to later runs.
- `{{name}}` marks a slot. The workflow passes its value to `fill`, which fails without a value.
- `src/sessions/prompts.mjs` lists the slots that insert a rule from `prompts/shared/`. Add a rule there when more than
  one prompt needs it.
- State the task, the allowed actions, the evidence, and the result format. Engineering Principles gives a session its
  laws, so leave them out. A round needs its procedure in the brief even [without the
  plugin](decisions.md#procedure-of-a-round).
- Use `{{ownerLanguage}}` for the fields that the owner reads. Ask for English in all others.
- Don't assume a named subagent, skill, or tool. Give the instruction that applies when the client lacks it.

## Public text

Everyone with access to the repository can read its issues. Report the class of a failure and a link to the run with
`publicStep` or `publicFailure`. Keep provider errors, log text, and local paths in T3. Publish
the summary of a coder's report and leave the raw report in T3.

## Versions and unfinished runs

T3 runs each run on the `version` it started with. `src/engine/versions.mjs` holds the versions of all workflows.

Raise the version when the change adds, renames, or reorders steps, or changes the schema of a stored result. Raise it
for each workflow that uses the changed module. A changed message or a fix inside a step can keep the version.

| Your action during an unfinished run | T3 |
| --- | --- |
| Edit a file and keep the version | Reloads the file. The unfinished run continues with the new code |
| Edit a file and raise the version | Keeps the old code and logs `Some workflow definition changes were not taken`. It takes the new version when the last old run ends |
| Raise the version and restart the server | Takes the new version and retires the old runs. They show `"retired": true` and never continue |

T3 never calls `onEnd` of a retired run, even after you cancel it. Its children, stands, and checkouts wait for the run
that continues the work. `/t3 resume` and a new run with the same `program` id clean them up first.

Before you restart a server with a raised version, list its unfinished runs with `t3 workflow list --status running`.
Repeat the command with `waiting` and `paused`. Let these runs end first.

## Finish the change

1. Write the test first for a defect, and see it fail. The [test guide](tests.md) shows where it belongs.
2. Run the tests of the area with `mise run test 'tests/<area>/*.test.mjs'`.
3. Run `mise run trial` after a change to child runs, cancellation, ownership, or restarts.
4. Update the guide that describes the behaviour.
5. Run `mise run check`. It reports the failures of all checks together.
