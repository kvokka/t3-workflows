// What a run tells the owner in T3. A chat message can answer an unrelated question, even after an idle check. So a
// notice goes to T3's store under a stable key: a retry leaves one copy, and it starts no chat turn.
import { step } from "./step.mjs";

export const pendingNotice = (name, thread, runId, text) => Effect.gen(function* () {
  const key = ["notifications", thread, runId, name].map(encodeURIComponent).join("/");
  yield* T3.store.entry(key, Schema.String).set(text);
  return `Pending for the owner in T3 at ${key}`;
});
// `before`: a look right before it, also where the run has no thread to tell.
export const notify = (name, thread, runId, text, before) => !thread && !before ? Effect.void :
  step(name, { returns: Schema.NullOr(Schema.String) }, Effect.andThen(before ?? Effect.void, thread ? pendingNotice(name, thread, runId, text) : Effect.succeed(null)));
