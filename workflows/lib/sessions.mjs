// What the sessions of the workflows share: the schema of a model, the default models and times, a workspace.
const S = Schema;

// A provider instance of T3's settings: its plugins, environment and launch arguments are the agent's.
export const Model = S.Struct({
  instanceId: S.String,
  model: S.String,
  options: S.optional(S.Array(S.Struct({ id: S.String, value: S.Union([S.String, S.Boolean]) }))),
});

// Workflow defaults are fixed at definition time. Each caller applies its own input overrides.
const claude = (model) => ({ instanceId: "claude-coder", model, options: [{ id: "effort", value: "high" }] });
const codex = (model, effort = "high") => ({ instanceId: "codex-coder", model, options: [{ id: "reasoningEffort", value: effort }] });
const opus = claude("claude-opus-5-5");
const fable = claude("claude-fable-5-2");
const astra = codex("gpt-6.3-astra");
const terra = "gpt-6.1-terra";

export const ARCHITECT = opus;
export const SCOUT = claude("claude-sonnet-5-5");
export const PLAN_REVIEWERS = [fable, astra];
export const SEAM = opus;
export const SEAM_REVIEWER = astra;
export const CODER = astra;
export const REVIEWER = fable;
export const QA = codex(terra, "medium");
export const SUMMARIZER = codex(terra);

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
