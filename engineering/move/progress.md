# Progress

A session with a compacted context goes on from here. This page gives the newest state alone.

## Cycle 10, implementer turn

The [latest review](reviews/9.md) left three findings open. Each one holds, so the review file has no objection.

### Done

| Finding | What holds now |
| --- | --- |
| 47 | Before a stash, a switch, a merge, and the removal of a worktree, a run looks at what Git would delete or couldn't restore. It waits for a person with the path and an advice |
| 48 | The commands of a stand, the CI command, and the budgets come from the commit that the run knows. The end-to-end tests run by the commit that their repair left |
| 49 | The store has the last word on the work of a branch in a checkout. Each session and script writes it, and whoever goes on compares with it. T3 can't cut it |

Independent reviews of these fixes looked for the same mistakes elsewhere. Each round found more, and the next commit took it in:

| Commit | What the reviews before it had found |
| --- | --- |
| `5ef0405` | A switch emptied the folder of a submodule, a stash changed the ends of lines, and a run could keep an edit that a person took back |
| `715cd0c` | An epic, a program, and `/t3 resume` missed what a session had left. A stash lost links, submodules, and edits behind `--assume-unchanged` |
| `67e1dc3` | A later loop of the owner wrote over the state of an epic. An old stash hid a new loss. A nested repository could go with a worktree |
| `435ff32` | The check before the removal of a worktree came before the wait for a lock. A deleted file counted as present, and an epic refused the repair that it had asked for |
| `919c04c` | A command that had waited for its turn could stash or move the branch of somebody else. The advice for a submodule broke it |
| `ec67c47` | The run never found a budget file behind a link to a folder. A commit of the mode alone counted for a lost edit |
| `5de078b` | A commit of the text in the index hid the loss of the one in the folder. A hint could belong to an older commit than its review |
| `4baa8f2` | A CI script that moved to another commit could pass that one after a stop. Planning began with a limit that no CI can have |
| `536ad72` | A second attempt of CI could run the script of another branch. A stash counted for work it doesn't have |
| `51ae793` | A session got a comment whose writer had left the list of trusted users. The report of a milestone missed a replacement reviewer |
| `d54a129` | The advice to restore a file led back to the same question. A hint stayed after a change of the presets of its platform |
| `e512e0c` | A session got a comment of somebody who had left the list in the same run. A nested repository hid an edit by a setting of its own |
| `99f4d56` | A session got the text of an issue whose writer had left the list. The advice to stage a folder dropped a text that the index alone had |
| `59a0da5` | A stash took a file that Git ignores under the name of a tracked one. A task in `/t3 resume` lost its writer |
| `10c2653` | A dropped milestone couldn't go home after the commit that its error asked for |
| `295a30b` | A program couldn't go on after a loop that had ended before its first session. An epic planned before it found that a member takes no push |
| `acb1b29` | A program published a commit that its architect had made and the run had refused. No session got a comment that a person had put back to an earlier text |
| `6c741d5` | A switch of a worktree with submodules broke the folder of another worktree |
| `f16158c` | A program that went on published a plan that the run before had refused. A loop couldn't continue from a commit without a usable CI command |
| `34aa7ce` | An outage of GitHub for some seconds stopped a run. A script went again from its start after the loss of the server, though it had ended |
| `2ced415` | A program went on for hours after somebody had closed its issue. A pull request that a person had merged before the end blocked the others |
| `c893422` | A loop of a member and a publication went on after somebody had closed the issue of the whole. A switch could leave the commit of a person in a submodule without a branch |
| `626dd04` | A push could go to a fork by an address of its own. Recovery moved a branch that somebody rebased or bisected elsewhere, and a repeated failure of CI counted as a new one |
| `1798c5c` | A program that went on after its goal pushed half a milestone to a ready pull request. The setup of a new clone left out the hook for commit messages, and a run of the tests passed over a missing file |
| `3ff1005` | A question about the next plan still went to a ready pull request, and a restart forgot that somebody had closed the issue. `connect-github.mjs --help` replaced a webhook |
| `66d6fcd` | In an outage of GitHub, a run took a closed issue for an open one. A milestone still went to a pull request that somebody had made ready meanwhile. An epic refused its own unfinished files after `go on` |
| `5456b6e` | A long list of passed tests hid the failed one, so two different failures counted as the same. A program went on with a goal whose file its branch lacked, and a coder began on the branch that the one before had left |
| `4e97e5c` | The marks of failed tests behind the prefix of a task in mise didn't count. A push that went out again relied on an old look at the pull request, and a comparison could still go to a fork |
| `f624d0b` | Tests of one name in two tasks of mise counted as the same failure. A goal in words could look like the path of a file, and the log of a Git hook ended the hints |

### Known and left as minor

Each case needs two faults at once or a change within seconds:

- T3 loses the result of the same CI step twice. An unstable attempt can then count as a stable one.
- Another repository has the same path and branch. Its record replaces the one of the first repository.
- Somebody replaces a worktree between the look at its mark and the next command of Git.
- The server stops between the notice of a question and the question. After a restart, it can still go out although somebody closed the issue.
- A push fails for a moment and goes out again after five seconds. A pull request that somebody made ready meanwhile gets it.
- The reply to the attachment of a sub-issue gets lost, and a person detaches that issue. The retry attaches it again.
- A failed epic lists drafts as drafts though somebody has closed or merged them since.

### Next

The reviewer carries out the last review.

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
   that instance stops with this reason. The instance `codex-coder` stops after the last update too. Its program `codex-trusted`
   reports `missing signed files`, since the plugin has a link under `.claude/skills/` that no signature covers. The owner has to take
   that link out of the plugin or let the program accept it. Runs on the other Codex instance work.
9. This machine refuses user namespaces, so the sandboxes of Claude Code and Codex don't start here. The browser of QA
   starts with `T3CODE_SERVER_BROWSER_SANDBOX=0`.
10. In this cycle the owner gave `mise run check` 600 seconds. A runner of GitHub took 142 to 404 of them. On this machine it depends on what
    else runs there, and one test still has 20 seconds. See the [measurements](../docs/tests.md#limits-of-a-scenario).
11. On 2026-12-25 a test wrote a wrong name and address for commits into the owner's global Git settings for some minutes
    and restored them. The scenarios now refuse to run outside their own home.
12. On 2026-12-26 a program named Entire put its own hooks into `~/.config/git/hooks` of this machine for some hours, and each commit failed
    there. The hooks have gone since, and the commits of this cycle went through those of the owner. Entire's hook for a push would send the logs
    of sessions once somebody sets it up in a repository. Nothing of that reached this one.
13. An RSA key can serve as `commands.identity` with at most 8,192 bits, since `age` refuses a longer one. The workflows refuse
    a signature with more than 3,000 characters, which no such key gives.
14. The fresh start of cycle 8 had left its T3 server at work on this machine. This turn stopped it. A test once
    committed into the local `main` here as well. Nobody pushed that, and the helper of the tests now refuses such a call.
15. The owner's instance `codex-coder` reads its key from the variable `MY_CLI_LLM_PROXY_API_KEY`. The T3 server that starts it
    needs this variable. Without it, each session there fails at once, and the run waits for the owner.
16. On 2026-12-27 the experiment of a reviewer wrote `test` as the name and address for commits into the owner's global Git settings. It
    had changed `HOME` and not `XDG_CONFIG_HOME`. For this reason, the eight commits from `626dd04` to `56690f0` show that name.
    This turn put both values back. To give these commits the right name, somebody has to force a push to `main`, which the owner decides.
