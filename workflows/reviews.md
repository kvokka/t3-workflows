# Before reviewing or changing workflows and project-bootstrap

Read the applicable entry and its evidence first. Reopen only with a new failing case, a changed
requirement or evidence that invalidates the reason. Cite it and update the entry. Fix new regressions.
These are engineering findings. Keep owner decisions separate. Unfinished work stays open.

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
