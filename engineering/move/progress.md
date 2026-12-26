# Progress

A session with a compacted context goes on from here. This page gives the newest state alone.

## Cycle 9, implementer turn

The [latest review](reviews/8.md) left three findings open. Each one holds, so the review file has no objection.

### Done

| Finding | What holds now |
| --- | --- |
| 44 | A request for a comment has a random word and its place in the text. The store keeps the address from the first look that finds the comment. A command goes by the order in which runs said something first, so no copy and no late comment makes an older start the newest one |
| 45 | `gh` gets the tokens of GitHub alone, and none shows in its results and errors. No text that a program prints for people has a credential of the server |
| 46 | The last CI has the id of its run, and its error says that a change has to go. A question about a change by somebody else pauses the run, whichever step finds it |

Independent reviews in ten rounds found the same mistakes elsewhere:

- A loop, an epic, and the setup of a program ended at such a question, and nobody could resume them.
- A change of the CI command, the budgets, or a page right behind a look counted as a failure of the project.
- A program took a commit by a person for its start after a pause in its setup, and one in a member for the work of its
  architect. It took a file of its own CI for the work of a person.
- A worktree that somebody moved, deleted, or replaced ended the run in some steps. Some advice couldn't work.
- An edit during the review ended a loop as not passed, and an epic that waited for its start took over the branch of a person.
- The text of a comment, the order on GitHub, and the store each gave another order once replies got lost.
- Other programs, the parser of JSON, and a build with a dead worker could show a credential. A build that lost its shell
  too left one on the disk.

A test covers each fix. Fixes for one place after another still left gaps between the steps. For this reason, a step now compares
the checkout with the state that the run recorded last. The tests `loop/anytime`, `epic/result`,
`program/anytime`, and `program/stand-anytime` change the checkout before each step of a run.

At first, this also asked a person about changes that the run itself had made. The tests `loop/stopped`, `epic/result`, and
`program/stopped` stop the server after each step, and the run has to go on without a person. One function now gives the evidence
for who made a change, after a session, a script, and a cancelled loop. The [decisions](../docs/decisions.md) have the limits
that no run can lift. The records of comments in the store have a new form. No release had the old one, so nothing reads it.

### Next

The reviewer turn. Nothing of the implementer turn remains open, and the [evidence](evidence.md) belongs to this cycle.

### To tell the owner

1. Engineering Principles has a private repository. This public one can't use its Git hooks or its Actions in
   CI, and a reader needs access to install it.
2. The guides install the plugin from `kvokka-agent/engineering-principles`. In cycle 2, `main` of
   `kvokka/engineering-principles` lagged behind it and answered in a format without a version, which the workflows refuse.
3. The Renovate app, the protection of `main`, and the settings of Actions need the owner.
4. Steps 3 to 6 of `docs/connect-commands.md` need an account of T3 Connect. Nobody has run them as written.
5. The dotfiles will have to supply `t3-workflows/settings.toml`. It gives the instances, the language, the address of
   T3, the identity, and the repositories of the commands.
6. By the old rule, the workflows keep nothing for an older version. The plugin's law on migrations now adds an exception
   for the records a program goes on from. If the owner prefers the old rule, they can restore it.
7. The Codex homes of the owner's instances need the hook of `docs/clients.md` before an `epic` or a `program` can start
   there, or the settings give the roles `architect` and `seam_reviewer` to Claude.
8. After each update of Engineering Principles, Codex waits for the owner to trust its hooks again. Until then every run on
   that instance stops with this reason. The program `codex-trusted` of the owner's instance `codex-coder` does this by
   itself at the start of a session there. After an update, start one session on that instance first.
9. This machine refuses user namespaces, so the sandboxes of Claude Code and Codex don't start here. The browser of QA
   starts with `T3CODE_SERVER_BROWSER_SANDBOX=0`.
10. On a runner of GitHub, `mise run check` took 170 to 288 of its 300 seconds in this cycle, and 204 with the last change of the
    tests. The runners differ in speed, so a slow one can still exceed the limit. On this machine it depends on what else runs
    there. When other programs kept all nine processors busy, the last cycle's code ran out of time. The new code passed. Beyond
    that it can run out of time too. See the [measurements](../docs/tests.md#limits-of-a-scenario).
11. On 2026-12-25 a test wrote a wrong name and address for commits into the owner's global Git settings for some minutes
    and restored them. The scenarios now refuse to run outside their own home.
12. On 2026-12-26 a program named Entire put its own hooks into `~/.config/git/hooks` of this machine, at 09:01 and again at
    19:33 local time. Each commit fails there since then, because `prek` gets the wrong name of the hook. This turn commits through a copy of
    the same hooks with the right name, so each commit had its checks. `entire disable --uninstall` removes them. Its hook for a push would
    also send the logs of sessions once somebody sets Entire up in a repository. Nothing of that reached this one.
13. An RSA key can serve as `commands.identity` with at most 8,192 bits, since `age` refuses a longer one. A short one, such as
    the usual Ed25519 key, also leaves more room for the text of a comment.
14. The fresh start of cycle 8 had left its T3 server at work on this machine. This turn stopped it. A test once
    committed into the local `main` here as well. Nobody pushed that, and the helper of the tests now refuses such a call.
15. The owner's instance `codex-coder` reads its key from the variable `MY_CLI_LLM_PROXY_API_KEY`. The T3 server that starts it
    needs this variable. Without it, each session there fails at once, and the run waits for the owner.
