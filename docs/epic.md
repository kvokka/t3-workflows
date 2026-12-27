---
type: Guide
title: Epic
description: Build one feature across the repositories of a product, from a shared plan to pull requests in merge order.
tags: [epic, repositories, planning, pull requests]
---

# Epic

`epic` builds one feature that touches more than one repository. After an architect planned it, the repositories agree
on their interfaces in code. Each then builds its part in its own [review loop](review-loop.md).

Start it from the **platform repository**, which lists the other repositories in `engineering/platform.toml`.
[Connect the project](connect.md) shows how to prepare the repositories. For one repository, use `review-loop`.
For a goal with more than one feature, use [a program](program.md).

```mermaid
flowchart TD
  task([feature]) --> scouts["Scouts read the repositories"]
  scouts --> plan["Architect: criteria, tasks, interfaces"]
  plan --> review["Plan review"]
  review -->|blocking findings| plan
  plan -->|needs you| you{{You}}
  you --> plan
  review --> interfaces["Interfaces: provider, clients, review"]
  interfaces --> loops["One review loop per repository, in parallel"]
  loops --> requests{"Open requests between repositories?"}
  requests -->|yes| loops
  requests -->|no| done([summary, branches, pull requests])
```

## The feature

In `task`, describe the state you want and how you would check it. Say what to leave out. The architect hasn't seen
your conversation. Instead of `task`, you can give an [issue](#issues-and-pull-requests).

The epic starts each repository from the commit of its checkout, or from `base`. Because it records these commits first,
it ignores later changes in your checkouts.

## The plan

1. **Scouts** read each repository and report what the feature means there. They don't change files. In a product
   with more than five repositories the architect first chooses which ones to read.
2. **The architect** writes the criteria, a task with a check for each repository that has to change, and the
   interfaces between them. It leaves the way to build each part to the repository. If the feature exceeds
   one epic, the plan covers a first part that works from end to end and lists the rest.
3. **A reviewer** checks the plan before anybody builds it. Blocking findings go back to the architect, up to two
   times. If the architect still disagrees with one, [you decide](follow.md#answer-a-question).

The architect asks you what no repository can answer. To see each plan before the work starts, set `approvePlan`.

While it plans, the architect can commit Markdown under `engineering/`, `GLOSSARY.md` and `COMPONENTS.md` of the
platform repository. Changes to other files there need a task and a review loop.

The epic works under the shared laws of the approved plan. If `engineering/laws/`, `engineering/platform-presets.toml`
or `engineering/platform.toml` changes later, the epic ends with `The shared laws changed after the plan was
approved.` Start a new epic to plan the work under the new laws.

## Interfaces first

Repositories that meet at an interface agree on it in code before the loops start.

1. The provider commits the interface with stub handlers.
2. Each client commits its calls to that interface and lists what it still needs.
3. The provider adds it or explains why not.
4. A reviewer compares all sides. Each side repairs the findings that concern it.

Independent interfaces go through these steps together. An interface that builds on an earlier one waits for it.
The settings call this work `seam`: choose its models with `roles.seam` and `roles.seam_reviewer`, or skip
step 4 with `seamReview`.

## The loops

Each repository with a task gets a review loop on the branch `epic/<id>`. The loops run in parallel, and
each replaces the stubs of its side. Its own tests check its part. An epic never starts the whole system: use a
program with a [stand](stand.md) for that.

If a loop ends without a pass, you get a question with these answers. This also applies to a loop that the epic starts
again for a [request](#requests).

| Answer | Effect |
| --- | --- |
| `more` | The loops go on with new limits. Your reason goes to their coders |
| `go on` | The epic goes on with the work so far. It ends as `failed`, unless a later loop for a [request](#requests) passes there |
| `stop` | The epic ends. The branches keep the work |

### Requests

A repository that needs something from another one sends a request. The other repository builds it and answers
`done`, or answers `refused` with a reason. Once the CI of a loop passes, each open request to it needs an answer before
the review. The next loop there takes a later one.

After the loops the epic starts those again that owe an answer or haven't read one, up to three times.

## The result

An epic passes when every loop passed and every request got an answer that its sender has read. The
[report](follow.md#read-the-reports) sums up the work. The result under `run-results/<run>` contains:

| Field | Value |
| --- | --- |
| `disposition` | `passed`, `failed` or `stopped` |
| `outcome` | How the epic ended |
| `branch` | `epic/<id>`, the same in every repository |
| `repos` | For each repository: `worktree`, `head`, and the addresses of its `issue` and `pull` |
| `summary` | The summary, or `null` |
| `rest` | What the plan left for a later epic, or `null` |

The epic doesn't merge. Merge the pull requests in the order of the report: providers come before their clients.

## Issues and pull requests

Give an epic the address of an issue in the platform repository as `issue`. If you leave out `task`, its title and body
serve as the task. In that case everybody who wrote or edited them needs a place on
[the list of trusted users](connect.md).

| When | What the epic does |
| --- | --- |
| The plan stands | Comments the plan on the issue. Opens a sub-issue for each repository with a task, blocked by the issues of its providers |
| The epic passed | Pushes the branches with commits, opens a pull request for each into the default branch and marks them ready |
| The epic failed or stopped after the plan | Opens draft pull requests instead. The report gives the state of each one, and lists those that somebody has merged or closed apart from the rest |
| Every end | Comments the summary and the pull requests in merge order |

The pull request of a repository closes its sub-issue. Close the epic's issue yourself after the last merge. If
the platform repository alone has a task, its pull request closes the epic's issue directly. The epic then skips the
sub-issue.

If you close the epic's issue earlier, you end the epic and its loops. They look at the issue before each session, script,
question, and push. The branches keep the work. To go on, open the issue again and comment `/t3 resume`. A run can also
pause with `Somebody closed <issue>` instead of an end. To give it up, [cancel it](follow.md).

Set `push` to `false` to keep the branches on the server without pull requests. Without `issue` an epic never
writes to GitHub. The agents of an epic don't read comments on the issue. To change the direction, answer its
questions, or cancel the epic and [go on](#go-on-after-an-epic) with a new task.

[Follow a run](follow.md#issues-and-pull-requests) covers commit messages, privacy, and failures on GitHub.

## Go on after an epic

The branches `epic/<id>` keep the work of an epic that ended without a pass.

### From its issue

Comment `/t3 resume` on the issue. A new epic starts [with the saved input](commands.md). It takes over
the branches, uncommitted work, reports, and your answers. It also closes the sub-issues of the first epic. Close the
old pull requests yourself when the new ones exist.

### One repository

When one loop needs more rounds, continue it in the worktree of the epic.

1. Find the last loop of that repository. Its title contains the name of the repository.

   ```sh
   t3 workflow list --tag epic/<id>
   ```

2. [Continue the loop](review-loop.md#continue-a-run) with the main checkout of the repository as `project` and
   [the epic's checkout](follow.md#branches) of it as `worktree`. This loop no longer sees requests of other
   repositories. Put the open ones into `task`.

3. Push the branch if the epic opened a pull request for it.

### By hand

1. Wait until the old epic ended. If its version [retired](follow.md#states), cancel it and each of its loops.
2. Start a new epic with the same `issue`, `base` and other settings. Give the whole `task` again unless the
   issue contains it.
3. Describe the earlier work in `begun`. This text goes to the sessions and stays out of GitHub. A later `/t3 resume` passes
   it on.

   ```json
   {
     "common": "Keep CSV as the format.",
     "repos": { "api": "Take over the commits of the branch epic/75783ef1." }
   }
   ```

To build what the plan left out, start another epic with `rest` as its task after you merged the first.

## Input

Pass these fields as JSON to `t3 workflow start epic`. Give paths in absolute form.

| Field | Default | Value |
| --- | --- | --- |
| `project` | Required | The main checkout of the platform repository, registered as a project in T3 |
| `task` | The title and body of `issue` | The feature and the state you want |
| `issue` | None | The address of an issue in the platform repository |
| `push` | `true` | With `issue`: push the branches and open pull requests at the end |
| `thread` | None | The ID of a T3 thread that keeps the reports |
| `base` | `HEAD` of each checkout | The branch or commit to start from. Every repository needs it |
| `worktrees` | New worktrees | Checkouts to work in, by repository, such as `{"api":"<path>"}`. Give a clean worktree of the repository. The epic switches it to its branch and leaves it in place at the end |
| `begun` | None | [Earlier work](#by-hand): `common`, `repos` and optional `planAnswers` |
| `approvePlan` | `false` | Ask you to approve the plan |
| `ciCycles` | `15` | The most runs of full CI for each loop |
| `reviews` | `3` | The most reviews for each loop |
| `planReviewers` | One reviewer with the role `plan_reviewer` | A list of reviewers who read the plan together, each with `client`, `model` or `effort`. `[]` skips the review |
| `seamReview` | `true` | `false` skips the review of interfaces |
| `roles` | [The settings](settings.md) | Another client, model, or effort by role. The loops use them too |

Plans, requests and `worktrees` use the short names of `engineering/platform.toml`. The platform repository has the
name `platform`. The workflows set `parent`, `writers`, and `given` for each other. Leave them out.
