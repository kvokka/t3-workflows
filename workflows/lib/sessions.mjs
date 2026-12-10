// What the sessions of the workflows share: the schema of a model, the default models and times, a workspace.
const S = Schema;

// A provider instance of T3's settings: its plugins, environment and launch arguments are the agent's.
export const Model = S.Struct({
  instanceId: S.String,
  model: S.String,
  options: S.optional(S.Array(S.Struct({ id: S.String, value: S.Union([S.String, S.Boolean]) }))),
});
export const ARCHITECT = { instanceId: "claude-coder", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
export const SUMMARIZER = { instanceId: "codex-coder", model: "gpt-6.1-terra", options: [{ id: "reasoningEffort", value: "high" }] };

export const SESSION_TIMEOUT = "1 hour";
// How long a session may stay silent between turns (it waits for its background work) before it is asked for its
// result; a review loop has its own, `LOOP_QUIET`.
export const QUIET = "10 minutes";
export const REVIEW_TIMEOUT = "30 minutes"; // read-only reviews of plans and seams
export const SUMMARY_TIMEOUT = "20 minutes";

export const existingWorktree = (worktreePath, branch) => ({
  type: "existing_worktree",
  worktreePath,
  ...(branch === undefined ? {} : { branch }),
});
