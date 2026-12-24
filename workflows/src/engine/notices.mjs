// What a run tells the owner in T3. A chat message can answer an unrelated question, even after an idle check, so a
// notice goes to T3's store under a stable key: a retry leaves one copy, and it starts no chat turn.
import { step } from "./step.mjs";

export const pendingNotice = (name, thread, runId, text) => Effect.gen(function* () {
  const key = ["notifications", thread, runId, name].map(encodeURIComponent).join("/");
  yield* T3.store.entry(key, Schema.String).set(text);
  return `Pending for the owner in T3 at ${key}`;
});
export const notify = (name, thread, runId, text) =>
  thread ? step(name, { returns: Schema.String }, pendingNotice(name, thread, runId, text)) : Effect.void;
