// The times of a session and the place it works in.
export const SESSION_TIMEOUT = "1 hour";
export const CODER_TIMEOUT = "2 hours";
export const REVIEW_TIMEOUT = "30 minutes"; // read-only reviews of plans, seams and completion
export const SCOUT_TIMEOUT = "30 minutes";
export const SUMMARY_TIMEOUT = "20 minutes";
// How long a session may stay silent between its turns (it waits for its background work) before it is asked for its
// result. A review loop has longer waits.
export const QUIET = "10 minutes";
export const LOOP_QUIET = "30 minutes";

export const existingWorktree = (worktreePath, branch) => ({
  type: "existing_worktree",
  worktreePath,
  ...(branch === undefined ? {} : { branch }),
});
