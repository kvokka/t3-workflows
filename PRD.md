# Build the T3 workflows anew from what the old ones taught

Agents carry out this document in turns without the owner. If you were started with a link to it, read all of it,
then `engineering/move/status.toml`, which says whose turn it is and does not exist before the first turn. Follow [How the work runs](#how-the-work-runs).

## Goal

The T3 Code workflows `program`, `epic`, `review-loop` and `github-comment` live in the owner's dotfiles,
[kvokka/dotfiles](https://github.com/kvokka/dotfiles), under `homedir/dot_t3/workflows/`. The work is done when

1. they live in this repository and work without the dotfiles,
2. their code, prompts, tests, documents and checks follow
   [Engineering Principles](https://github.com/kvokka-agent/engineering-principles), and
3. started from this repository on a real T3 server, they carry real tasks in test repositories to the end.

**This is a greenfield built on experience.** The old workflows proved two things: the approach works, and it cannot be
moved to another machine or project. They grew as a mixture of the workflows themselves, the setup of new projects,
general rules of development and details of the one project they served. Take what is valuable, leave the rest, and
shape the result so that it is portable and pleasant to use. Structure, file formats, inputs, names and the contract
with projects may all change. No run is in progress and no project depends on the old workflows, so keep no
compatibility.

A tidy copy with green tests fails the goal. So does a clean rewrite that loses the lessons the old code holds.

## Decided by the owner

1. **The dotfiles are optional.** Without a settings file the workflows run on their own defaults.
2. **Defaults name T3's built-in instances**, `claudeAgent` and `codex`. The dotfiles replace them with their own
   profiles, `claude-coder` and `codex-coder`, which stay in the dotfiles.
3. **Defaults use the short names of Anthropic models**, `opus` and `sonnet`.
4. **Settings live in one declarative file**, which the dotfiles can supply.
5. **Trusted people come from the Engineering Principles list.** The agent's GitHub account is not on the owner's
   list. A project without its own list uses the owner's personal one. This is an approved exception to the rule that
   nobody is trusted without a project list. With neither list, trust nobody.
6. **The `/t3` commands on GitHub issues stay**, with a fixed link from each repository to its local checkout.
7. **Nothing is removed from the dotfiles or moved out of them in this work.** Copy. An addition they need goes into a worktree
   and a pull request of its own, which the owner merges. Improving the dotfiles is not a goal.
8. **Work goes straight to `main` of this repository**, without worktrees or pull requests.
9. **Compatibility with the old workflows is not needed.** What a project must provide may change freely.
   Change no existing project all the same: test in repositories made for it in the GitHub organization `umum-ai`.
10. **The owner invokes the skill `engineering-principles:project-bootstrap`** for the initial setup of this
    repository. Read its `SKILL.md` and recipes in the installed plugin and follow them.
11. **Each subject has one home.** Engineering Principles owns the rules of development and the setup of projects.
    This repository owns what concerns T3 workflows alone. The workflows and the `project-bootstrap` skill in the
    dotfiles will be deleted later, replaced by these two.

The [review record](https://github.com/kvokka/dotfiles/blob/master/homedir/dot_t3/workflows/reviews.md) of the
workflows holds earlier decisions of the owner, such as a new coder session after each CI cycle, the review score and
the temporary hints. Keep each decision and its reason. How it is built may change. Where a principle seems to
contradict the decision itself, keep the decision and put the question into the final report.

## Out of scope

- Switching the owner's machine to the new version. [What follows](#after-this-work) describes it.
- A release or a tag. Each needs the owner's request.
- New abilities the old workflows did not have, and a port to TypeScript.

## What to bring

Import from the dotfiles with Git history, from one commit of `master`. Record its hash in the status file.

| Source in the dotfiles | Here |
| --- | --- |
| `homedir/dot_t3/workflows/` | The workflows, prompts, tests, scheduler trial and review record |
| `homedir/dot_claude/skills/epic/`, `review-loop/` | The skills that start runs from a chat |
| `homedir/dot_claude/skills/project-bootstrap/` | Only what concerns T3 workflows alone, see below |
| `tools/t3-context.py`, `tools/t3_context_index.py`, `tests/test_t3_context.py` | The code navigation, if it still earns its upkeep in the new structure |
| `.github/workflows/t3-workflows.yaml` | The basis of the CI |
| `AGENTS.md`, `homedir/dot_t3/README.md` | The rules and explanations about the workflows, such as the owner's language |

### Project setup

Create no `project-bootstrap` here. The skill of that name in Engineering Principles grew out of the one in the
dotfiles and already holds most of it. Go through the old skill part by part:

| A part that | Goes |
| --- | --- |
| Engineering Principles covers | Nowhere. Follow the plugin and link to it where a reader needs it |
| Concerns T3 workflows alone, such as what a run needs from a project and how to check it | Here, as a guide, a check or a small skill for connecting a project to the workflows |
| Is a general rule the plugin lacks | Into the final report as a proposal. You have no permission to edit the plugin's repository |
| Describes the project the old workflows served | Nowhere |

### The contract with projects

Design anew what a project must provide, and ask for as little as possible. Start from what Engineering Principles
already gives every project and add only what the workflows cannot do without.

| Old | Check first whether this replaces it |
| --- | --- |
| `epic.json`, the map of repositories | `engineering/platform.toml` with local copies (`docs/platform-laws.md` and `docs/platform-revisions.md` of the plugin) |
| `engineering/system/` with rules, topics and an overview | Platform laws, which the plugin delivers to each session, and the platform overview in `engineering/docs/platform/` |
| Branches of other repositories explained in a brief | The task's revision file, `[EP refs: <path>]` |
| `engineering/decisions.md`, `assumptions.md`, `rules-*.md`, `development.md` | The paths and markers of the plugin for laws, decisions and guides |
| The script `ci-fix` | Git hooks. The plugin's recipe for T3 has no such script |
| `ci` and the `stack-` scripts in `t3.json` | They stay as that recipe defines them |

Never send a session a rule that the plugin already gives it. A repository without the plugin must still work with
`review-loop`. Say in the documents what `epic` and `program` need beyond that.

### What to keep

Before you redesign, write down in `engineering/move/behaviour.md` the abilities and lessons worth keeping, one line
each, and the test that proves each one in the new code once it exists. Sources are the READMEs, the review record, the
tests and the fixes in the Git history. Think of recovery after a crash, no second start after a lost reply, one
command per comment, ownership of worktrees, cancellation, and limits. List what you drop and why. Dropping something
is fine when it served only the old structure, one project or an older way of working. The reviewer judges the list first.

For comparison, on 2026-12-25 at dotfiles commit `8b19e6a4`, `node --test` over `lib/*.test.mjs` ran 554 tests in 13 seconds
on 9 cores, 550 passed and 4 were skipped for missing options.

## What the principles change

The installed plugin holds the laws. Read the required ones and, before each kind of work, the conditional ones that
its index names. For these sessions also read `standards/t3-workflows.md`. This table lists known gaps. It is a start,
not the full list: go through every law and every module.

| Subject | Now | Required |
| --- | --- | --- |
| Settings | Constants in `lib/sessions.mjs`, `lib/connected.mjs` and a text file with the language | [One TOML file](#settings), checked when read |
| Client of a role | `review-loop.mjs` infers it from the instance name, so the built-in `codex` gets Claude's part of the brief | Taken from the settings |
| Trust | `lib/github.mjs` gives agents the comments of every collaborator | Only those of [trusted people](#decided-by-the-owner), read from the project's default branch |
| Session presets | No session names one | `[EP: coder]` or `[EP: utility]` on the first line of every new session, by role. A continued thread gets none. The header does no harm where the plugin is missing |
| Prompts | They repeat general rules on code, tests and documents | The task, allowed actions, evidence and result format. Remove what a law already says |
| Subagents | Briefs name `helper` and `writer`, which only the owner's profiles define | A fallback for an instance without them |
| Structure | About 150 files in one `lib/` folder, tests and test doubles among them | Modules by responsibility, with allowed directions of dependency that a check enforces. The folder T3 loads holds no tests |
| Personal data | A repository, a login and local paths of the owner in code and documents | None. Examples use invented names |
| Setup | None | `mise.toml` with `tasks.toml`, hooks, Renovate, `t3.json`, `.engineering-principles.toml`, `engineering/trusted-users.toml`, `AGENTS.md` imported by `CLAUDE.md` |
| Checks | Tests and navigation in CI | One command for everything: lint, unused code, dependency directions, vulnerabilities, tests, scheduler trial, prose and links |
| CI | Jobs without a timeout | Timeouts, least permissions, pinned actions, triggers by the CI law |
| Tests | Some skip without options, the order is fixed | No silent skips, random order with a printed seed, the time budgets of the principles |
| Documents | READMEs beside the code, with paths of the owner's home | Guides for users in `docs/`, for developers in `engineering/docs/`, decisions where the principles allow them |

Decide the target structure first and record it in `engineering/docs/`. Then work in small commits that each keep
the checks green, so that a reviewer can follow them.

### Settings

`t3-workflows/settings.toml` under `$XDG_CONFIG_HOME`, or under `.config` in the home directory. Every key is
optional. The names below are a proposal. Improve them if the configuration law asks for it.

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

- T3 resolves `opus` and `sonnet` through its model catalog. It has no such names for Codex, so those defaults name
  a release.
- A run reads the file once, at its start, and keeps the values. A later edit reaches new runs only.
- A missing file means the defaults. A file that does not parse, an unknown key or an unusable value ends the run
  before its first session, and the error names the key.
- Node has no TOML parser. `smol-toml` works beside a workflow file.
- Timeouts, limits, prompts and schemas stay in the code.

## Try the workflows for real

T3 loads workflows from the one folder in `T3CODE_WORKFLOWS`. Read
[T3's guide](https://github.com/pingdotgg/t3code/blob/main/docs/user/workflows.md) first. Use a separate T3 server
with its own data. This was tried on 2026-12-25 with T3 0.1.17: such a server ran a workflow from another folder with
a real Claude session.

```sh
export T3CODE_HOME="$(mktemp -d)"
mkdir -p "$T3CODE_HOME/userdata"
echo '{"workflowsEnabled":true}' > "$T3CODE_HOME/userdata/settings.json"
T3CODE_WORKFLOWS="$PWD/<folder with the workflows>" T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=false \
  t3 serve --host 127.0.0.1 --no-browser
```

- `--port 0` is refused. Without `--port` T3 takes a free one and writes it to `userdata/server-runtime.json`.
- Every `t3` command for the trial needs the same `T3CODE_HOME`. Without it the command acts on the owner's server.
  Never restart that server, change its files or start a workflow on it.
- `t3 workflow start` needs `--key`. Add each test checkout with `t3 project add`.
- For the owner's profiles copy `claude-coder` and `codex-coder` from `providerInstances` of the owner's T3 settings.
  Copy no secrets. Shell commands of these profiles run in a sandbox. Check that it can reach the test checkouts.
- Stop the server you started at the end of the turn.

Create private repositories named `t3-workflows-test-<purpose>` in `umum-ai`, with small invented projects. The
agent's account can create and archive repositories there but not delete them. Reuse them, touch no other
repository of the organization, and archive them after the last review. Give the owner the list to delete.

These runs cost money. Prove details with tests and the scheduler trial first. Use cheaper models through the
settings while you debug, and the defaults for the runs that count.

| Scenario | It passes when |
| --- | --- |
| **Fresh start.** Someone follows `docs/` in an empty home directory without the dotfiles and connects a new project | The first `review-loop` runs with nothing beyond the documented steps |
| **Loop.** `review-loop` on one repository with a task that needs code and a test | The run ends as passed, CI is green on the resulting commit, and the feature works when you use it |
| **Epic.** `epic` on two repositories where one uses an interface of the other | Both loops pass and the two results work together |
| **Program.** `program` with two milestones, a stand, QA and an issue | Both milestones are built, QA leaves evidence, and the issue and pull requests show the state |
| **Restart.** The test server is killed and started again in the middle of one of these runs | The run goes on and repeats no finished work |
| **Profiles.** The loop once with no settings file and once with the owner's instances | Each session ran on the instance and model expected |
| **Refusal.** The agent's account writes `/t3 epic` and an ordinary comment on a test issue | No run starts and no agent sees the text |

An accepted `/t3` command needs a trusted person, so prove that path in the scheduler trial with GitHub played.

For each run write to `engineering/move/evidence.md`: the date, the commit of this repository, the scenario, the
settings, the run id, links to the result, and what went wrong. A run proves a scenario until a later commit changes
code or prompts it exercises.

## Acceptance

- [ ] Every ability kept in `engineering/move/behaviour.md` works and has its test, and every dropped one has a reason.
- [ ] Every scenario above has valid evidence.
- [ ] One command runs all checks and passes locally from a fresh clone and in CI on `main`.
- [ ] An unknown key in the settings ends a run before its first session, and the error names the key.
- [ ] An edit of the settings during a run changes nothing in that run.
- [ ] A comment by someone outside the trusted list reaches no agent and starts no command.
- [ ] No file here holds personal data of the owner or depends on the dotfiles.
- [ ] Every applicable law of Engineering Principles is met, or its exception is a decision of the owner.
- [ ] A reader with T3 and no knowledge of the dotfiles can install the workflows, connect a project and start a run
      from `docs/`.
- [ ] Nothing here repeats what Engineering Principles owns, and no format of the old workflows is still supported.
- [ ] The dotfiles lost nothing.

## How the work runs

Two agents take turns. The owner asks for a new top-level T3 thread for each turn, started by the agent that ends the
turn before. One cycle is an implementer turn and the review of it.

| Turn | Instance, model and effort | Started with |
| --- | --- | --- |
| Implementer | `claudeAgent`, `claude-opus-5-6`, effort `xhigh` | `/goal` |
| Reviewer | `codex`, `gpt-6.3-astra`, reasoning effort `high` | A plain message |

The loop ends when a review passes, after the review of cycle 10, or when the work is [blocked](#when-to-stop).

### State

`engineering/move/status.toml` is committed to `main` and holds the state between turns.

```toml
cycle = 1
turn = "implement"        # implement, review, passed, stopped or blocked
source_commit = ""        # the dotfiles commit the import came from
principles_commit = ""    # the plugin commit the work is judged by
handed_over_commit = ""   # what the next turn starts from
```

The first implementer creates it. Fix `principles_commit` in cycle 1. A law that changes later goes to the final
report and does not extend the loop.

Only one turn runs at a time, in the main checkout of this repository. At the start, check that you are on `main`,
that the tree is clean and equal to `origin/main`, and that `turn` is yours. If it is not, find out why before you
change anything. Work of an earlier attempt at the same turn is yours to finish.

### Implementer turn

1. Read this file, the status, the latest review in `engineering/move/reviews/` and the laws.
2. In cycle 1, do the whole of this document. In later cycles, resolve every finding of the latest review, look for
   the same fault elsewhere, and finish whatever else is open here.
3. Use subagents for independent parts. They share the checkout, so give each its own files, and commit yourself.
   Begin the brief of a separate session with its preset.
4. Commit and push to `main` often. Keep a short list of what is done and what is next in
   `engineering/move/progress.md`, so that a session with a compacted context can go on.
5. If a finding is wrong, answer it under the finding in the review file with evidence. Do not work around it.
6. Before you end: all checks pass locally, CI on the pushed commit is green, evidence is current, and every server
   and process you started is stopped.
7. [Hand over](#hand-over) to the reviewer. This is the last action of the turn.

### Reviewer turn

You review everything the implementer has done, at the commit handed over. Change nothing but your review and
the status file.

1. Read this file, the status, `behaviour.md`, `evidence.md`, earlier reviews and the laws. Review the whole
   repository in cycle 1. Later, review the changes since the last review, their effects and every open finding.
2. Compare with the source at `source_commit`: look for valuable abilities missing from `behaviour.md`, abilities
   kept there that do not work, and decisions of the owner that no longer hold. A different structure, format or name
   is no finding by itself. A leftover of the old mixture is one.
3. Go through each law and each acceptance criterion yourself. Run the full check from a fresh clone. Do not take the
   implementer's word for a result.
4. Before a pass, run the **Loop** scenario yourself on that commit and check the evidence of the others.
5. Write `engineering/move/reviews/<cycle>.md` with the verdict first. Give each finding a number that is never
   reused, its severity, file and line, what fails and how to see it, and what would settle it.
   Answer each objection of the implementer: accept it or keep the finding with new evidence.

| Severity | Meaning |
| --- | --- |
| Significant | A criterion is not met, an ability to keep is lost or wrong, a law is broken, a decision of the owner is ignored, or evidence is missing |
| Minor | Anything else. It is worth fixing and does not extend the loop |

The verdict is **passed** only when no significant finding is open. Set no quota of findings and do not raise a
settled one again without new evidence.

Then commit and push the review with the new status:

- **Passed:** set `turn = "passed"` and [finish](#finish).
- **Not passed, cycle below 10:** add 1 to `cycle`, set `turn = "implement"` and hand over to the implementer.
- **Not passed, cycle 10:** set `turn = "stopped"` and finish.

### Hand over

1. Push everything. Put the hash of the last work commit in `handed_over_commit`, set the next `turn`, and push that.
2. Find this repository's project with `t3_project_list`, by its folder. Read every page.
3. Call `t3_thread_launch` once with
   - `projectId` of that project and `workspaceStrategy` `{"type": "root"}`, so that no worktree is made,
   - `modelSelection` from the table above, with `options` `{"effort": "xhigh"}` for Opus or
     `{"reasoningEffort": "high"}` for Astra,
   - `runtimeMode` `full-access`,
   - `title` `t3-workflows <cycle>/10: implement` or `review`,
   - `clientRequestId` `t3-workflows-move-<cycle>-<turn>`, which keeps a repeated call from starting a second thread,
   - the `message` below.
4. If the reply is lost, look for the thread with `t3_thread_list` and repeat the call with the same
   `clientRequestId`. If the launch is refused, the work is blocked.
5. End your turn. Do not wait for the other thread, and change nothing after the launch.

Message to the implementer. `/goal` must be the very first characters, so it carries no preset header:

```text
/goal The implementer turn of cycle <cycle> in PRD.md of this repository is complete: every step of its section "Implementer turn" is carried out, the work is pushed to main with green CI, and the reviewer's thread is started as "Hand over" says. The goal is also met when the work is recorded as blocked as "When to stop" says. Read PRD.md in full first. The owner is away: decide by PRD.md and the laws.
```

Message to the reviewer:

```text
[EP: coder]
Carry out the reviewer turn of cycle <cycle> in PRD.md of this repository. Read PRD.md in full first and follow its section "Reviewer turn" to the end, including the hand-over or the finish. The owner is away: decide by PRD.md and the laws.
```

### When to stop

Decide what this document and the laws let you decide, and record it. Stop only when the work cannot go on without
the owner: a missing access, an exhausted limit of a provider or a contradiction between decisions of the owner.
First finish everything that does not depend on it. Then set `turn = "blocked"`, push, start no thread, and end with
what is missing, where the owner gets it and how to go on.

The owner may have to install the Renovate app, protect `main` or change the Actions settings of this repository,
since the agent's account has write access only. List these in the final report. They do not block.

### Finish

The reviewer archives the test repositories and ends with a report to the owner, in the owner's language: the verdict,
the cycles used, what works with links to the evidence, open findings, changes of the laws since the start, changes of
the source since `source_commit`, pull requests that wait in the dotfiles, and steps for the owner.

This file and `engineering/move/` stay until the owner accepts the result. Then they are removed, after everything
of lasting value has moved to the project's documents.

## After this work

The dotfiles will name a released version, and a script that chezmoi runs on each apply will install it into the
folder T3 reads. It replaces that folder as a whole, and only while no run is `running`, `waiting` or `paused`.
Otherwise it keeps the old version and names the runs. The old workflows and the old `project-bootstrap` then leave the
dotfiles. Design the layout here
so that such an installation needs a copy of one folder and its production dependencies.
