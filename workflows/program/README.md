# `program`: a goal built milestone by milestone

How a program plans, builds and merges its milestones; the epics it runs, GitHub, the limits and changing the
workflows are in [epic/README.md](../epic/README.md).

```mermaid
flowchart TD
  goal([the goal: a text or a file of the root]) --> ms["Architect: bring the roadmap up to date,<br/>detail only the next milestone"]
  ms -->|the goal is reached| fin([done])
  ms --> epic["epic: the milestone, from the branch program/id"]
  epic --> stand["With qa: QA on the stand checks what a user sees against the task"]
  stand -->|"falls short, twice at most"| again["epic again, from the branch of the one before"]
  again --> stand
  stand --> merge{"passed, and not one the owner asked to see?"}
  merge -->|yes| ff["Merge: program/id moves forward to the milestone"]
  merge -->|no| askMerge{{"Owner, on the same stand: merge, drop, stop"}}
  askMerge -->|merge| ff
  askMerge -->|drop| next
  askMerge -->|stop| halt([stopped])
  ff --> next["Start the run of the next milestone, with the report of this one"]
  next --> ms
```

- **Nothing is planned whole in advance.** The architect reads the goal, the roadmap and how the milestone before
  ended, and details only the next milestone: a part that works end to end, sized to one epic: at most about
  5,000 changed lines per repository, tests included, and not far below it. The one after a milestone that did not
  pass closes what it left open.
- **The first milestone is the skeleton**: every repository running together through `stack-up`, on the thinnest
  path through the system.
- **The memory between milestones is the roadmap**, a file of the root that the architect commits: the goal, links to
  the owner's decisions that bound the work ahead (their text is in the root's record of decisions, once), the
  owner's directions to the program still in force, each with what ends it, the
  milestones done as one line each, what still holds for the work ahead, the milestones
  ahead as a short list. Every architect is a new session that reads all of it, so it grows with what is open, not
  with the milestones done: the architect removes a line once it is no longer true or the code says it, and what a
  milestone built is in its issue.
- **The program's branches.** Every repository has `program/<id>`, and each milestone's epic starts from it. A
  merged milestone moves those branches forward to the commit its epic ended on. `main` is never touched: the owner
  merges the program's branches when they choose.
- **One folder per repository.** Every repository has one worktree of the program, and each milestone's epic builds
  in it, on its own branch `epic/<id>` (`worktrees` of the epic's input): the milestones follow one another, so one
  folder holds their builds, and a milestone starts on the build cache of the one before. After a merge or a drop
  the folder is back on `program/<id>`; what a milestone left uncommitted goes to a stash named after its branch.
- **A milestone is no release.** What an earlier milestone wrote (a format, stored data, a binary) binds no later
  one, until the goal names a release. An obligation the goal does not state (a compatibility, a migration, a
  guarantee, a supported version) is the owner's to take on: the architects leave it out and name it in `decisions`,
  the plan's reviewers send back a plan that takes one on, and the run puts the program architect's before the
  owner with its `note` (one comment on the program's issue, named after the milestone, and a message to `thread`)
  and goes on.
- **The owner speaks on the program's issue.** The architect of a milestone gets the comments there that no run
  wrote and none has read, of those who may write to the repository (its owner, a member, a collaborator). It takes
  each for what it is. A decision says what holds when the program is over (a choice of the product settled, a
  rule set, an access or a budget given): the architect records it where the root keeps the owner's decisions. A
  direction says what this program is to do ("this first", "QA once more", "milestones of up to 13,000 lines",
  "ten hours without questions", "stop"): the architect carries it out and records it as no decision; one that
  holds beyond the milestone stays in the roadmap until it ends, and one to stop ends the program (`stop` of the
  architect's result; `"program": "<id>"` goes on). An "ok" to the agents' choices is an acceptance, which makes
  none of them the owner's decision. An observation, a hint or a wish it acts on (a fault repaired, a wish
  planned). Its `note` answers them, says what it took each for, and asks what a later milestone needs. Once
  its plan stands, each comment it got is marked with 👀, and no later architect is given it again: what binds the
  work ahead is in the roadmap and the record of decisions. It is how the owner corrects a program that does not stop
  for them. A question that stops the program (the architect's, a milestone to merge) is a comment there too, for
  GitHub to tell the owner; it is answered in T3.
- **A milestone built in part.** The epic's architect may plan the first part of a milestone that works end to
  end, and names what it left out (`rest` of its plan). The milestone is merged and closed like any other, with
  what was left out in its closing comment, in its report and before the architect of the next milestone, whose
  issue names the milestone it follows; that one gets a comment with the address of the next.
- **QA checks what a user sees, and the milestone is built again until it holds.** When the architect gave the
  milestone something new to see in a user interface (`qa: true` of its plan) and its epic passed, the milestone's
  stand comes up from the program's worktrees by the root's `stack-up`. On it QA, a cheap session with a browser,
  checks each page, screen or flow the milestone's task asks for, as a user would, takes its picture and says
  `pass` or `fail`, without looking for why. It makes no request to an API, runs no CLI, walks no earlier work and
  waits for no timer: the loops' acceptance tests stay the gate. Its checks go on the milestone's issue with the
  pictures, which the run pushes to the root's branch `qa/<id>/m<n>-<k>`. When a check fails (or the stand does not
  start), the issues of that epic are closed and a new epic builds the milestone again from the branch it ended
  on (key `<id>/m<n>/qa<k>`), its architect told the task, what was built and what QA found; then QA checks again.
  After two such epics a milestone QA still fails did not pass, and goes to the owner. Not every milestone has
  something to show: an API, a CLI, a refactor, lints, groundwork or a project with no user interface gets no QA.
  The stand QA left goes down once the owner answered, or at once when they are not asked.
- **The owner is not asked midway.** A milestone that passed is merged without asking, and the program goes on to
  its goal. The owner decides on a milestone that did not pass, and, when they asked to see the milestones
  (`autoMerge: false`), on each that passed and gives them something to see or try (the architect's `review`; a
  milestone only the agents need, such as groundwork or a refactor, is merged unasked). They decide on the work
  itself, not its code: the stand stays up until they answer (the one QA left, else brought up for them), with
  what QA saw and the worktrees. Merge
  it as it is (the next milestone closes what it left open), drop it, or stop.
- **The architect asks only what blocks the next milestone.** A decision a later milestone needs waits in the
  roadmap, and the run that plans that milestone asks it. A question gives the owner what to decide on: the
  options, what each changes, a recommendation.
- **One run per milestone.** A run starts the next one and ends, so each journal stays short.

## Start a program

```sh
t3 workflow start program --key "<slug>-$(date +%Y%m%d-%H%M)" \
  --input "$(jq -n --arg root /abs/root --arg thread "$T3CODE_THREAD_ID" '{$root, $thread, goal: "PRD.md"}')"
```

The run is followed like an epic's: [Start a run](../epic/README.md#start-a-run).

## The input of `program`

| Field | Default | What |
|---|---|---|
| `root` | | the absolute path of the root repository's checkout |
| `goal` | | what to build: the text, or the file of the root that holds it |
| `issue` | one the program opens in the root repository | the address of the program's issue in the root repository: the program reports to it on [GitHub](../epic/README.md#github) |
| `thread` | | the thread that hears of every milestone |
| `autoMerge` | `true` | `false`: show the owner each milestone that passed and has something to see, on its stand, before it is merged |
| `milestones` | `10` | at most this many milestones from this run on. A program holds at most 100 milestones over all its runs: each is a sub-issue of the program's issue, and GitHub refuses a 101st, which ends the run. A goal that needs more is several programs |
| `base` | each checkout's `HEAD` | where the program's branches start |
| `architect` | Opus on `claude-coder` | the program's architect |
| `epic` | | fields of each milestone's `epic` input: `rounds`, its models |
| `qa` | Terra 6.1 on `codex-coder`, medium | the model of the session that checks on its stand what a user sees against the milestone's task |
| `program` | | the id of a program to go on with, after it reached its limit of milestones, stopped, was cancelled or lost a run to a restart of T3: the run goes on after the last milestone that was merged or dropped, or plans the one that was not again, on its issue, told how it ended ([GitHub](../epic/README.md#github)). It refuses to start while a run of the program is under way, but for one T3 cannot go on with, which it ends. The id is in the program's issue: the name of its branch, `program/<id>`, and the marker `<!-- t3 program <id> -->` of its body and of each run's comment |
