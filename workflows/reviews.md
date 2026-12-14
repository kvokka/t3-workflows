# Before reviewing or changing workflows and project-bootstrap

Read the applicable entries first: the owner's decisions, then the engineering findings and their evidence.

## Owner decisions

The owner chose each of these and gave the reason. A review takes them as given: it proposes neither the
removal nor the rejected alternative, and asks no question the reason already answers. Only the condition
in the row or the owner's word reopens one. When the owner explains a behaviour or chooses an option,
add the row here and the reason in the README of the part it concerns, in the same change.

| Decision | What stays and why | Reopen when |
|---|---|---|
| Sessions | [Protect the prompt cache and keep each session's context small](README.md#the-idea). A session that waits longer than its provider keeps the cache pays for its whole context again. Claude drops the cache after 5 minutes. The price of a Codex coder doubles above 272k tokens of context. A fresh session with a short brief costs less than either and starts compact. Continuing one thread through CI or another long wait is rejected as the more expensive option. | A provider keeps the cache through a full CI run and charges the same for a long context. |
| Coder | [A new coder session follows every CI cycle](review-loop/README.md#a-round), by design. Full CI outlasts the cache, see Sessions. Returning the result to the same coder thread is rejected. Code: [review-loop.mjs](review-loop.mjs). | As for Sessions. |
| Seams | [Every seam phase runs in a new session](epic/README.md#seams), see Sessions. Reusing a thread per repository is rejected. The default seam session is `SEAM` in [the session defaults](lib/sessions.mjs), Opus at high effort. `coder` in `epic.json` and `seam` in the input override it. Code: [lib/epic-seams.mjs](lib/epic-seams.mjs). | As for Sessions. |
| Hints | [Temporary hints](review-loop/README.md#temporary-hints) stay. They are the agents' memory between runs, so that one mistake is not repeated run after run. The owner needs them. An empty store is no evidence against them. Code: [lib/lessons.mjs](lib/lessons.mjs). | Live runs show that sessions do not use the hints. |
| Commands | [Commands on an issue](README.md#commands-on-an-issue) keep their reservations, ordering and pauses. GitHub can deliver one comment twice, and a command is carried out once. Code: [github-comment.mjs](github-comment.mjs), [lib/commands.mjs](lib/commands.mjs), [lib/commands-start.mjs](lib/commands-start.mjs), [lib/commands-resume.mjs](lib/commands-resume.mjs). | GitHub guarantees a single delivery. |
| Program issue | [A program always works with an issue](program/README.md#github): the one it is given or one it opens. A mode without an issue is rejected. Code: [program.mjs](program.mjs). | The owner asks for it. |
| Continuation | [Going on with a cancelled program](program/README.md#going-on-with-a-program) plans the open milestone again, even when its build had passed. T3 cannot continue a workflow run. That is on T3's roadmap, and the owner wants no replacement written here. Code: [lib/program-resume.mjs](lib/program-resume.mjs). | T3 ships continuing a run. |
| Score | [The review score](review-loop/README.md#a-round) stays. The owner reads it to see quickly where the work stands. Blocking findings decide a pass. The score has no part in it. Removing the score is not to be proposed. Prompt: [reviewer.md](review-loop/reviewer.md). | The owner asks for it. |
| Procedure | [The loop's brief](review-loop/README.md#a-round) holds the procedure of a round, because a loop also runs in a project that was never bootstrapped. The templates of project-bootstrap hold the project's facts. Prompt: [coder.md](review-loop/coder.md). | The owner asks for it. |
| Coder profiles | [The coder profiles](../README.md#the-coder-profiles) hold the owner's choices for the sessions the workflows run on: ponytail in every main session, whatever its role, and the context limits of the `context-budget` plugin as they are. The reasons are there. | The owner asks for it. |
| Language | [What the owner reads is in the owner's language, the rest in English](../README.md#the-owners-language). Agents work best in English. An instruction to write another language spreads to everything a session passes on and makes the work worse. The language is set once for the environment, not in one provider's settings. A language for a provider, a profile or a role is rejected, and so is asking every agent to write the owner's language. Prompts: [question.md](lib/question.md), [submission.md](lib/submission.md). Code: [lib/shell.mjs](lib/shell.mjs). | The owner asks for it. |

## Engineering findings

Reopen one only with a new failing case, a changed requirement or evidence that invalidates the reason.
Cite it and update the entry. Fix new regressions. Unfinished work stays open.

| Outcome | What was checked and why it stays | Reopen when |
|---|---|---|
| Trade-off | [Dirty milestone](lib/program-preview.test.mjs). Keep the committed diff for drop or stop on the verified branch. Uncommitted changes block merge. A foreign checkout blocks publication too. | A comparison exposes unaccepted work or the owner changes the recovery choices. |
| Trade-off | [Replacing claims with pool slots](https://github.com/kvokka/dotfiles/pull/184) loses ownership on pause. [Crash replay](lib/script-replay.test.mjs) also needs the command lock after worker death. | The scheduler holds both lifetimes through cleanup. |
| Disproved | [A locked registration proves checkout succeeded](lib/script-replay.test.mjs). A failed hook leaves the same lock. Require the creator mark before reuse. [A switch can also fail after moving HEAD](lib/program-publish.test.mjs). Check the pending switch even at the accepted SHA. | Git provides durable proof of hook success. |
| Trade-off | [Bootstrap](lib/project-program.test.mjs) compares working inputs to the selected commit to catch local-only files. Launch reads committed files. A new base and a continuation select different member revisions. | Both operations need the same inputs and revision policy. |
| Disproved | [Pushing root first pins hosted CI](lib/review-loop-ci.test.mjs). A queued job can read a later tip. Keep both SHAs as job inputs. | The host guarantees an immutable pair. |
| Trade-off | [Overview edits](lib/epic-result.test.mjs) keep plan approval. All rule topics bind the build. The overview is informational. | The overview becomes normative. |
| Trade-off | [Shared profiles](https://github.com/kvokka/dotfiles/pull/201) sent coder duties to reviewers. Scope instructions by role and provider in the [brief](lib/review-loop-followup.test.mjs). | Clients can scope those instructions to the same recipients, including native children. |
| Disproved | [Full codec runs](https://github.com/kvokka/dotfiles/pull/196) alone missed invalid replies. Default decoding silently dropped [premature replies](lib/step.test.mjs) and [reviewer checks](lib/review-loop.test.mjs). Reject excess fields before journalling agent output in the [test runtime](lib/test-runtime.mjs) and [scheduler trial](trial/fakes.mjs). Child inputs use the workflow payload codec. | T3 changes which schemas are closed or the test engine enforces the same boundaries itself. |
| Trade-off | [A queued CI command](lib/script-replay.test.mjs) can succeed after waiting longer than its execution budget. Show total time including locks and use the command's timeout signal. Separate timers would need a start signal from inside the locked shell. | A scheduling decision needs queue time or the runner reports it directly. |
| Trade-off | [The stand has separate states for the owner's preview](lib/program-preview.test.mjs): none yet, so the preview may bring one up; none to be started, after the checks stopped it or found no `stack-up`; and the stand shown. Folding the first two lets a preview restart a stand the checks stopped on purpose. | The preview no longer starts a stand of its own. |
| Trade-off | [Push and pull request of an epic](lib/epic-result.test.mjs) and [of a program](lib/program-publish.test.mjs) share `delivery`, `pullRequest` and `setPulls` of [lib/github.mjs](lib/github.mjs). What is left differs: an epic pushes the reviewed commit root first with the root pinned, a program skips commits a merge already published and checks unread comments before marking ready. One function for both would take a flag per difference. | Both push the same commits in the same order. |
