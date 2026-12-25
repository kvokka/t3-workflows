# T3 workflows

A coding agent that works alone reviews its own code and loses the start of a long task.
Somebody has to run the full checks and carry the findings of a second agent back to the first.
These workflows for [T3 Code](https://github.com/pingdotgg/t3code) do that work.
You describe a task, and a run hands back commits that passed your CI and an independent review.

Use a plain T3 thread for a change you want to steer yourself. Start a workflow for a task you
can describe in full and leave.

| You have | Start | You get |
| --- | --- | --- |
| A task for one repository | [`review-loop`](docs/review-loop.md) | Reviewed commits on the branch you chose |
| A feature that spans repositories | [`epic`](docs/epic.md) | One plan, interfaces built first, and a reviewed branch in each repository |
| A goal too large for one feature, such as a first product version | [`program`](docs/program.md) | One milestone after another, with an issue and draft pull requests on GitHub |

A run asks you when it needs a decision from you. It leaves merging into your default branch to you.

## See a run

The owner of `shop` starts a `review-loop` with this task on the branch `export-orders`.

```markdown
Export orders as CSV

Add a **Download CSV** button to the orders page. The file has one line per order.
Done when a test downloads the file for two orders and for none.
```

The first review sends the work back, and the second one passes.

| Round | Coder | CI | Reviewer |
| --- | --- | --- | --- |
| 1 | Adds the button, the export, and a test with two orders | Green | Sends the work back. The test without orders doesn't exist, and that download fails |
| 2 | Adds the missing test and fixes the export | Green | Passes the commit with a score of 9 out of 10 |

The result in T3 names the branch and counts the rounds. The run also stores a summary there.

```json
{
  "disposition": "passed",
  "outcome": "passed: CI 2/15 · review 2/3 · 9/10",
  "branch": "export-orders",
  "score": 9,
  "ciCycles": 2,
  "reviews": 2
}
```

The commits wait on `export-orders` for the owner to read, push, and merge.

## Get started

1. [Install the workflows](docs/install.md) into T3 Code.
2. [Run a first review loop](docs/first-run.md) in a project.
3. [Connect your products](docs/connect.md) for the larger workflows.

## Where to go next

| Task | Guide |
| --- | --- |
| Start, follow, or stop a run | [Follow a run](docs/follow.md) |
| Choose models and the language of reports | [Settings](docs/settings.md) |
| Start runs from a GitHub issue | [Commands on issues](docs/commands.md) |
| Look up anything else | [All guides](docs/README.md) |
| Change a workflow | [Development](engineering/README.md) |
